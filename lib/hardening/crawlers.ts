import snapshot from './crawler-ranges.json';
import { normalIp } from './ip';

/**
 * Round 50 (review P1-1, P1-2): is this request from a real search or AI-search crawler? Those are never counted by the limits.
 *
 * The check uses only the IP lists each vendor publishes as JSON (below). A request is verified when BOTH:
 *   - its User-Agent names that vendor's crawler, and
 *   - its address is inside one of that vendor's published ranges.
 * Anything else, including a crawler User-Agent from an address outside the ranges, is a normal visitor and is counted. There is no
 * DNS lookup and no network on the request path: the check is a scan of an in-memory table, so it cannot be slowed or spoofed through
 * reverse DNS, and it has no "could not check, let it through" path.
 *
 * The table: a live copy fetched from the vendors (server side, 4 s timeout per list) and kept about 24 hours, falling back list by
 * list to the copy bundled in lib/hardening/crawler-ranges.json, so the check never depends on a live fetch. The live refresh runs in
 * the background on Vercel only (never awaited by a request), retries a failed list after an hour, and the daily health cron fetches
 * every list itself and reports how fresh each one is (lib/hardening/health.ts).
 *
 * PerplexityBot, ClaudeBot and other agents are not in the table: they share the visitor limit (owner decision, LAUNCH.md round 50).
 */

export type CrawlerVendor = 'google' | 'bing' | 'apple' | 'duckduckgo' | 'openai';

export interface CrawlerList {
  id: string;
  vendor: CrawlerVendor;
  url: string;
  /** The User-Agent tokens this list's crawlers send. */
  ua: RegExp;
}

const GOOGLE_UA = /\b(?:Googlebot(?:-Image|-News|-Video)?|Google-[A-Za-z-]+|GoogleOther(?:-Image|-Video)?|Storebot-Google|AdsBot-Google(?:-Mobile)?|Mediapartners-Google|APIs-Google|FeedFetcher-Google|GoogleProducer)\b/;
const GOOGLE_IPRANGES = 'https://developers.google.com/static/search/apis/ipranges';

export const CRAWLER_LISTS: readonly CrawlerList[] = [
  { id: 'googlebot', vendor: 'google', url: `${GOOGLE_IPRANGES}/googlebot.json`, ua: GOOGLE_UA },
  { id: 'google-special-crawlers', vendor: 'google', url: `${GOOGLE_IPRANGES}/special-crawlers.json`, ua: GOOGLE_UA },
  { id: 'google-user-triggered-fetchers', vendor: 'google', url: `${GOOGLE_IPRANGES}/user-triggered-fetchers.json`, ua: GOOGLE_UA },
  { id: 'google-user-triggered-fetchers-google', vendor: 'google', url: `${GOOGLE_IPRANGES}/user-triggered-fetchers-google.json`, ua: GOOGLE_UA },
  { id: 'bingbot', vendor: 'bing', url: 'https://www.bing.com/toolbox/bingbot.json', ua: /\b(?:bingbot|BingPreview|msnbot|adidxbot)\b/i },
  { id: 'applebot', vendor: 'apple', url: 'https://search.developer.apple.com/applebot.json', ua: /\bApplebot(?:-Extended)?\b/i },
  { id: 'duckduckbot', vendor: 'duckduckgo', url: 'https://duckduckgo.com/duckduckbot.json', ua: /\b(?:DuckDuckBot|DuckAssistBot)\b/i },
  { id: 'oai-searchbot', vendor: 'openai', url: 'https://openai.com/searchbot.json', ua: /\bOAI-SearchBot\b/i },
  { id: 'chatgpt-user', vendor: 'openai', url: 'https://openai.com/chatgpt-user.json', ua: /\bChatGPT-User\b/i },
];

// ---------------------------------------------------------------------------------------------------------------------------------
// Addresses and ranges

type Range = { v: 4; net: number; mask: number } | { v: 6; net: bigint; mask: bigint };

function ipv4(addr: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
}

function ipv6(addr: string): bigint | null {
  const full = normalIp(addr);
  if (!full.includes(':')) return null;
  const groups = full.split(':');
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.reduce((acc, g) => (acc << BigInt(16)) + BigInt(parseInt(g, 16)), BigInt(0));
}

const ALL6 = (BigInt(1) << BigInt(128)) - BigInt(1);

export function parseRange(cidr: string): Range | null {
  const [addr, bitsRaw] = cidr.trim().split('/');
  const bits = Number(bitsRaw);
  if (!addr || !Number.isInteger(bits)) return null;
  const v4 = ipv4(addr);
  if (v4 !== null) {
    if (bits < 0 || bits > 32) return null;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return { v: 4, net: (v4 & mask) >>> 0, mask };
  }
  const v6 = ipv6(addr);
  if (v6 === null || bits < 0 || bits > 128) return null;
  const mask = bits === 0 ? BigInt(0) : (ALL6 >> BigInt(128 - bits)) << BigInt(128 - bits);
  return { v: 6, net: v6 & mask, mask };
}

export function inRanges(ip: string, ranges: readonly Range[]): boolean {
  const addr = normalIp(ip);
  const v4 = ipv4(addr);
  if (v4 !== null) return ranges.some((r) => r.v === 4 && ((v4 & r.mask) >>> 0) === r.net);
  const v6 = ipv6(addr);
  if (v6 === null) return false;
  return ranges.some((r) => r.v === 6 && (v6 & r.mask) === r.net);
}

/** The prefixes in a vendor file: { prefixes: [{ ipv4Prefix } | { ipv6Prefix }] } (Google, Bing, Apple, DuckDuckGo and OpenAI use it). */
export function prefixesOf(json: unknown): string[] | null {
  const list = (json as { prefixes?: unknown })?.prefixes;
  if (!Array.isArray(list)) return null;
  const out: string[] = [];
  for (const p of list) {
    const v = (p as { ipv4Prefix?: unknown; ipv6Prefix?: unknown }) ?? {};
    const s = typeof v.ipv4Prefix === 'string' ? v.ipv4Prefix : typeof v.ipv6Prefix === 'string' ? v.ipv6Prefix : null;
    if (s && parseRange(s)) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The table: live copy per list, else the bundled copy

interface Loaded {
  ranges: Range[];
  count: number;
  fetchedAt: number | null;
  creationTime: string | null;
  seed: boolean;
  source: 'live' | 'bundled';
}

type SnapshotEntry = { seed?: boolean; creationTime?: string | null; fetchedAt?: string | null; prefixes: string[] };
const SNAPSHOT = (snapshot as { lists: Record<string, SnapshotEntry> }).lists;

function fromPrefixes(prefixes: string[]): Range[] {
  return prefixes.map(parseRange).filter((r): r is Range => r !== null);
}

const bundled = new Map<string, Loaded>(
  CRAWLER_LISTS.map((l) => {
    const e = SNAPSHOT[l.id] ?? { prefixes: [] };
    const ranges = fromPrefixes(e.prefixes);
    return [l.id, { ranges, count: ranges.length, fetchedAt: e.fetchedAt ? Date.parse(e.fetchedAt) : null, creationTime: e.creationTime ?? null, seed: e.seed === true, source: 'bundled' as const }];
  }),
);
const live = new Map<string, Loaded>();
const lastAttempt = new Map<string, { at: number; ok: boolean }>();
let inFlight: Promise<RefreshResult[]> | null = null;

export const LIVE_TTL_MS = 24 * 3_600_000;
/** A live copy older than this is no longer used (the bundled copy is). */
export const LIVE_MAX_AGE_MS = 48 * 3_600_000;
/** A list that failed to fetch is not tried again for this long (negative caching). */
export const FAILED_RETRY_MS = 3_600_000;
export const FETCH_TIMEOUT_MS = 4000;

/** Test hook. */
export function resetCrawlerTable(): void {
  live.clear();
  lastAttempt.clear();
  inFlight = null;
}

export function tableFor(id: string, now: number = Date.now()): Loaded | null {
  const l = live.get(id);
  if (l && l.fetchedAt !== null && now - l.fetchedAt <= LIVE_MAX_AGE_MS) return l;
  return bundled.get(id) ?? null;
}

export interface RefreshResult {
  id: string;
  ok: boolean;
  /** Ranges in the copy now in use. */
  count: number;
  /** The vendor's own creationTime of the copy in use, when it says one. */
  creationTime: string | null;
  source: 'live' | 'bundled';
  seed: boolean;
  error?: string;
}

type FetchFn = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** Fetches every list now (the health cron, the refresh script). A failed list keeps its previous copy. Never throws. */
export async function refreshCrawlerRanges(fetchFn: FetchFn = fetch as unknown as FetchFn, now: () => number = Date.now): Promise<RefreshResult[]> {
  return Promise.all(
    CRAWLER_LISTS.map(async (l): Promise<RefreshResult> => {
      let error: string | undefined;
      try {
        const res = await fetchFn(l.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const prefixes = prefixesOf(json);
        if (!prefixes || prefixes.length === 0) throw new Error('no prefixes in the file');
        const ranges = fromPrefixes(prefixes);
        const ct = (json as { creationTime?: unknown }).creationTime;
        live.set(l.id, { ranges, count: ranges.length, fetchedAt: now(), creationTime: typeof ct === 'string' ? ct : null, seed: false, source: 'live' });
        lastAttempt.set(l.id, { at: now(), ok: true });
      } catch (e) {
        error = e instanceof Error ? e.message.slice(0, 80) : 'fetch failed';
        lastAttempt.set(l.id, { at: now(), ok: false });
      }
      const t = tableFor(l.id, now());
      return { id: l.id, ok: !error, count: t?.count ?? 0, creationTime: t?.creationTime ?? null, source: t?.source ?? 'bundled', seed: t?.seed ?? false, ...(error ? { error } : {}) };
    }),
  );
}

/** Lists due a background refresh: never tried, a good copy older than 24 h, or a failure more than an hour ago. */
export function dueForRefresh(now: number = Date.now()): boolean {
  return CRAWLER_LISTS.some((l) => {
    const a = lastAttempt.get(l.id);
    if (!a) return true;
    return now - a.at >= (a.ok ? LIVE_TTL_MS : FAILED_RETRY_MS);
  });
}

/**
 * Starts a background refresh when one is due. Returns the promise (for waitUntil) or null. Only on Vercel (VERCEL=1): local runs and
 * tests use the bundled copy and never reach the network.
 */
export function maybeRefreshInBackground(now: number = Date.now(), onVercel: boolean = process.env.VERCEL === '1'): Promise<unknown> | null {
  if (!onVercel || inFlight || !dueForRefresh(now)) return null;
  inFlight = refreshCrawlerRanges().finally(() => {
    inFlight = null;
  });
  return inFlight.catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The question the limits ask

/** The lists whose crawler the User-Agent names. Empty for an ordinary browser, which then needs no address check at all. */
export function claimedLists(userAgent: string | null | undefined): CrawlerList[] {
  const ua = userAgent ?? '';
  if (!ua) return [];
  return CRAWLER_LISTS.filter((l) => l.ua.test(ua));
}

/** The list that verifies this request, or null. Pure and in memory. */
export function verifiedCrawler(ip: string, userAgent: string | null | undefined, now: number = Date.now()): CrawlerList | null {
  for (const l of claimedLists(userAgent)) {
    const t = tableFor(l.id, now);
    if (t && inRanges(ip, t.ranges)) return l;
  }
  return null;
}
