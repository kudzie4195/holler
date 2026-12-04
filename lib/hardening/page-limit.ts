import { clientIp, LIMITS, type Limit } from '@/lib/auth/limits';
import { skipLimitForSearchBot, type DnsDeps } from './bots';
import { ipBucket } from './ip';

/**
 * Round 50 (HOLLER_HARDENING_ENABLED): the light per-address limit on the public data pages, run by proxy.ts before the page.
 * - Only /local..., /for... and /storms... (the pages that list records). Guides, home, /data and /check are not counted here
 *   (/check has its own limiter, lib/check/limit.ts).
 * - Verified Googlebot and Bingbot never count (lib/hardening/bots.ts). Every other agent, AI crawlers included, shares the same
 *   generous limit as a person: nothing is blocked by name, robots.txt is unchanged.
 * - Fails open: if the counter errors or takes longer than PAGE_LIMIT_TIMEOUT_MS, the page is served as before, so a slow database
 *   never slows a page by more than that.
 * - Over the limit: a short 429 page in English and Spanish with Retry-After, noindex and no-store, so it is never cached or indexed.
 */
export const PAGE_LIMIT_TIMEOUT_MS = 400;

export function isLimitedPublicPath(pathname: string): boolean {
  return pathname === '/local' || pathname.startsWith('/local/') || pathname === '/for' || pathname.startsWith('/for/') || pathname === '/storms' || pathname.startsWith('/storms/');
}

export interface PageGateDeps {
  hit: (limits: Limit[]) => Promise<'allowed' | 'limited' | 'error'>;
  dns?: DnsDeps;
  timeoutMs?: number;
}

export type PageGate = 'allowed' | 'limited' | 'bot';

export async function gatePublicPage(request: Request, deps: PageGateDeps): Promise<PageGate> {
  const ip = clientIp(request);
  if (await skipLimitForSearchBot(ip, request.headers.get('user-agent'), deps.dns)) return 'bot';
  const limit = LIMITS.publicPageIp(ipBucket(ip));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'error'>((resolve) => {
    timer = setTimeout(() => resolve('error'), deps.timeoutMs ?? PAGE_LIMIT_TIMEOUT_MS);
  });
  try {
    const r = await Promise.race([deps.hit([limit]), timeout]);
    return r === 'limited' ? 'limited' : 'allowed';
  } catch {
    return 'allowed';
  } finally {
    clearTimeout(timer);
  }
}

const RETRY_AFTER_SECONDS = 600;

/** The polite answer: plain words in both languages, a link home, Retry-After. */
export function tooManyPagesResponse(): Response {
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Slow down a little | Holler</title></head>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5">
<h1>Too many pages in a short time</h1>
<p>You opened a lot of pages very quickly. Wait about 10 minutes, then try again. If you use Holler for work, signing in shows your full feed.</p>
<div lang="es">
<h2>Demasiadas páginas en poco tiempo</h2>
<p>Abrió muchas páginas muy rápido. Espere unos 10 minutos y vuelva a intentarlo. Si usa Holler para trabajar, inicie sesión para ver todas sus alertas.</p>
</div>
<p><a href="/">Holler home</a> · <a href="/es" hreflang="es" lang="es">Inicio en español</a></p>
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
