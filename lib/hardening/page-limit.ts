import { clientIp, LIMITS, type Limit } from '@/lib/auth/limits';
import { maybeRefreshInBackground, verifiedCrawler } from './crawlers';
import { ipBucket } from './ip';
import { recordWouldLimit } from './log-mode';
import { isSignedInMember, type MemberDeps } from './member';

/**
 * Round 50 (HOLLER_HARDENING_ENABLED): the per-address limit on the public record pages, run by proxy.ts before the page.
 * - Only /local..., /for... and /storms... (the pages that list records). Guides, home, /data and /check are not counted here
 *   (/check has its own limiter, lib/check/limit.ts).
 * - Never counted: verified search and AI-search crawlers (published IP lists, lib/hardening/crawlers.ts) and signed-in Holler members
 *   (lib/hardening/member.ts). A crawler User-Agent from any other address is a visitor like anyone else.
 * - Prefetches (review P1-3): Next.js strips its own flight headers (rsc, next-router-prefetch, next-router-state-tree) from the request
 *   Proxy sees and normalises the .rsc URL, so a link prefetch cannot be told from a client-side navigation. What the browser itself
 *   sends is still visible: a document load has Sec-Fetch-Dest: document (or an Accept that lists text/html), while the router's
 *   prefetches and soft navigations are fetch() calls with Sec-Fetch-Dest: empty. Those, plus anything marked Purpose/Sec-Purpose:
 *   prefetch or still carrying a flight header or the _rsc parameter, count against a separate budget ten times larger
 *   (LIMITS.publicPagePrefetchIp), so each costs a tenth of a page. Everything else (a script with no browser headers) counts in full.
 * - Fails open: if the counter errors or takes longer than PAGE_LIMIT_TIMEOUT_MS, the page is served as before.
 * - Log mode (HOLLER_HARDENING_ENABLED=log): counted the same way, never limited; a would-be 429 is recorded (lib/hardening/log-mode.ts).
 * - Over the limit (on): a short 429 page in English and Spanish with Retry-After, noindex and no-store, so it is never cached or indexed.
 */
export const PAGE_LIMIT_TIMEOUT_MS = 150;

export function isLimitedPublicPath(pathname: string): boolean {
  return pathname === '/local' || pathname.startsWith('/local/') || pathname === '/for' || pathname.startsWith('/for/') || pathname === '/storms' || pathname.startsWith('/storms/');
}

export type RequestKind = 'document' | 'prefetch';

/** How a page request counts: in full ('document') or as a tenth ('prefetch'). */
export function requestKind(request: Request): RequestKind {
  const h = request.headers;
  const purpose = `${h.get('sec-purpose') ?? ''} ${h.get('purpose') ?? ''}`.toLowerCase();
  if (purpose.includes('prefetch') || purpose.includes('prerender')) return 'prefetch';
  if (h.get('rsc') || h.get('next-router-prefetch') || h.get('next-router-segment-prefetch')) return 'prefetch';
  try {
    if (new URL(request.url).searchParams.has('_rsc')) return 'prefetch';
  } catch {
    // keep going
  }
  const dest = (h.get('sec-fetch-dest') ?? '').toLowerCase();
  if (dest === 'empty') return 'prefetch';
  return 'document';
}

export interface PageGateDeps {
  hit: (limits: Limit[]) => Promise<'allowed' | 'limited' | 'error'>;
  member?: MemberDeps;
  timeoutMs?: number;
  mode?: 'log' | 'on';
  now?: number;
  /** Where to hand a background promise (proxy's event.waitUntil). */
  waitUntil?: (p: Promise<unknown>) => void;
}

export type PageGate = 'allowed' | 'limited' | 'crawler' | 'member' | 'logged';

export function pageLimitFor(request: Request, bucket: string): Limit {
  return requestKind(request) === 'prefetch' ? LIMITS.publicPagePrefetchIp(bucket) : LIMITS.publicPageIp(bucket);
}

export async function gatePublicPage(request: Request, deps: PageGateDeps): Promise<PageGate> {
  const now = deps.now ?? Date.now();
  const bg = maybeRefreshInBackground(now);
  if (bg && deps.waitUntil) deps.waitUntil(bg);
  const ip = clientIp(request);
  if (verifiedCrawler(ip, request.headers.get('user-agent'), now)) return 'crawler';
  if (await isSignedInMember(request.headers, deps.member)) return 'member';
  const bucket = ipBucket(ip);
  const limit = pageLimitFor(request, bucket);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'error'>((resolve) => {
    timer = setTimeout(() => resolve('error'), deps.timeoutMs ?? PAGE_LIMIT_TIMEOUT_MS);
  });
  let r: 'allowed' | 'limited' | 'error';
  try {
    r = await Promise.race([deps.hit([limit]), timeout]);
  } catch {
    r = 'error';
  } finally {
    clearTimeout(timer);
  }
  if (r !== 'limited') return 'allowed';
  if (deps.mode === 'log') {
    const p = recordWouldLimit(deps.hit, 'page', bucket, now);
    if (deps.waitUntil) deps.waitUntil(p);
    return 'logged';
  }
  return 'limited';
}

const RETRY_AFTER_SECONDS = 600;

/** The polite answer: plain words in both languages, a link home, Retry-After. */
export function tooManyPagesResponse(): Response {
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Slow down a little | Holler</title></head>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5">
<h1>Too many pages in a short time</h1>
<p>This address opened a lot of pages very quickly. Wait about 10 minutes, then try again. Members who are signed in are never limited.</p>
<div lang="es">
<h2>Demasiadas páginas en poco tiempo</h2>
<p>Desde esta dirección se abrieron muchas páginas muy rápido. Espere unos 10 minutos y vuelva a intentarlo. Los miembros con sesión iniciada nunca tienen este límite.</p>
</div>
<p><a href="/">Holler home</a> · <a href="/login">Sign in</a> · <a href="/es" hreflang="es" lang="es">Inicio en español</a></p>
</body></html>
`;
  return new Response(body, {
    status: 429,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'retry-after': String(RETRY_AFTER_SECONDS),
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
    },
  });
}
