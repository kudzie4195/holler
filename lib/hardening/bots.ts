import { normalIp } from './ip';

/**
 * Round 50: is this request from a real Googlebot or Bingbot? Those two are never rate limited (HOLLER_HARDENING_ENABLED).
 *
 * Vercel does not pass a "verified bot" header to the app (its verified-bot list is used inside the firewall only), so this uses the
 * check Google and Bing document themselves: a reverse DNS lookup of the address must give a host under the crawler's own domain, and a
 * forward lookup of that host must give the same address back. A User-Agent alone proves nothing (anyone can send "Googlebot").
 *
 * Domains (conservative on purpose):
 * - Google: googlebot.com and google.com. Not googleusercontent.com: Google Cloud machines rented by anyone have reverse names there.
 * - Bing: search.msn.com.
 * Only a request whose User-Agent claims one of the two is looked up, so a normal visitor never waits for DNS. A verified address is
 * remembered on this server instance for 6 hours, a failed one for 1 hour.
 *
 * When DNS itself fails or times out for a claimed crawler, the answer is 'unknown', and the callers let the request through without
 * counting it, so a real crawler is never limited by a DNS hiccup (the documented, conservative fallback). The price: a scraper that
 * claims to be Googlebot from an address whose reverse DNS it controls and makes time out is not limited by Holler's own counters; the
 * Vercel firewall (LAUNCH.md, round 50 owner steps) is the layer for that.
 */

const GOOGLE_UA = /\b(?:Googlebot|Googlebot-Image|Googlebot-News|Googlebot-Video|Google-InspectionTool|GoogleOther|Storebot-Google)\b/i;
const BING_UA = /\b(?:bingbot|BingPreview|msnbot|adidxbot)\b/i;
const GOOGLE_HOSTS = ['googlebot.com', 'google.com'];
const BING_HOSTS = ['search.msn.com'];

export type SearchBot = 'google' | 'bing';
export type BotVerdict = 'verified' | 'not_verified' | 'unknown';

/** Which crawler the User-Agent claims to be, if either. A claim only: never trust it without verifySearchBot. */
export function claimedSearchBot(userAgent: string | null | undefined): SearchBot | null {
  const ua = userAgent ?? '';
  if (GOOGLE_UA.test(ua)) return 'google';
  if (BING_UA.test(ua)) return 'bing';
  return null;
}

/** True when host is exactly one of the domains or a name under it ("crawl-66-249-66-1.googlebot.com"), never "evilgooglebot.com". */
export function hostUnder(host: string, domains: readonly string[]): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

export interface DnsDeps {
  reverse: (ip: string) => Promise<string[]>;
  lookup: (host: string) => Promise<string[]>;
  now: () => number;
  timeoutMs: number;
}

const VERIFIED_TTL_MS = 6 * 3_600_000;
const FAILED_TTL_MS = 3_600_000;
const CACHE_MAX = 5000;
const cache = new Map<string, { verdict: 'verified' | 'not_verified'; until: number }>();

/** Test hook: forget every remembered answer. */
export function clearBotCache(): void {
  cache.clear();
}

function remember(key: string, verdict: 'verified' | 'not_verified', now: number): void {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { verdict, until: now + (verdict === 'verified' ? VERIFIED_TTL_MS : FAILED_TTL_MS) });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('dns timeout')), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

/** Node's resolver (proxy.ts and route handlers run on Node.js). Loaded on first use so the module stays importable anywhere. */
export async function nodeDns(): Promise<DnsDeps> {
  const dns = await import('node:dns/promises');
  return {
    reverse: (ip) => dns.reverse(ip),
    lookup: async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address),
    now: () => Date.now(),
    timeoutMs: 1500,
  };
}

/** Reverse then forward DNS for a claimed crawler. 'unknown' when DNS failed or timed out; 'not_verified' when the names do not match. */
export async function verifySearchBot(ip: string, bot: SearchBot, deps: DnsDeps): Promise<BotVerdict> {
  const addr = normalIp(ip);
  if (!addr || addr === 'unknown') return 'not_verified';
  const key = `${bot}:${addr}`;
  const now = deps.now();
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.verdict;
  const domains = bot === 'google' ? GOOGLE_HOSTS : BING_HOSTS;
  let names: string[];
  try {
    names = await withTimeout(deps.reverse(addr), deps.timeoutMs);
  } catch (e) {
    // ENOTFOUND: the address has no reverse name at all, so it is not the crawler. Anything else is a DNS failure.
    if ((e as { code?: string })?.code === 'ENOTFOUND') {
      remember(key, 'not_verified', now);
      return 'not_verified';
    }
    return 'unknown';
  }
  const candidates = names.filter((n) => hostUnder(n, domains));
  if (candidates.length === 0) {
    remember(key, 'not_verified', now);
    return 'not_verified';
  }
  let failed = false;
  for (const host of candidates.slice(0, 3)) {
    try {
      const back = await withTimeout(deps.lookup(host), deps.timeoutMs);
      if (back.some((a) => normalIp(a) === addr)) {
        remember(key, 'verified', now);
        return 'verified';
      }
    } catch {
      failed = true;
    }
  }
  if (failed) return 'unknown';
  remember(key, 'not_verified', now);
  return 'not_verified';
}

/**
 * The one question the limiters ask: should this request skip the counter? True for a verified crawler and for a claimed one whose
 * DNS check could not finish ('unknown'); false for everyone else, including a claimed crawler whose DNS does not match.
 */
export async function skipLimitForSearchBot(ip: string, userAgent: string | null | undefined, deps?: DnsDeps): Promise<boolean> {
  const bot = claimedSearchBot(userAgent);
  if (!bot) return false;
  try {
    const verdict = await verifySearchBot(ip, bot, deps ?? (await nodeDns()));
    return verdict !== 'not_verified';
  } catch {
    return true;
  }
}
