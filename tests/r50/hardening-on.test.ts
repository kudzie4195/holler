// Round 50 (HOLLER_HARDENING_ENABLED on, and "log"): the anti-copy and anti-scrape changes after review, and the SEO guard: with the
// switch on, canonical, hreflang, robots, the sitemap, llms.txt and the structured data are what they are with it off, and the only change
// to the city page HTML is the hidden data attributes.
// Crawlers are verified only by the vendors' published IP lists (no DNS anywhere); signed-in members and verified crawlers are never
// limited; prefetches count a tenth; "log" never limits and records would-be limits for the health email.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AS_OF, items, placeData, weekData } from './fixtures';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/seo/data', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/data')>()),
  loadPlaceData: vi.fn(async (slug: string) => placeData(slug)),
}));
vi.mock('@/lib/seo/week-data', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/week-data')>()),
  loadWeekData: vi.fn(async (slug: string, week: string) => weekData(slug, week)),
}));
vi.mock('@/lib/check/load', () => ({
  loadCheck: vi.fn(async () => ({
    ok: true,
    checkedAt: AS_OF,
    items: items('permits', 30, 5000).map((i) => ({ ...i, place: 'Atlanta, GA', lat: 33.75, lon: -84.39 })),
  })),
}));
type L = { key: string; max: number; windowSeconds: number };
type HitAnswer = 'allowed' | 'limited' | 'error';
const hitMock = vi.fn<(limits: L[]) => Promise<HitAnswer>>(async () => 'allowed');
vi.mock('@/lib/auth/ratelimit', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/ratelimit')>()),
  hit: (limits: L[]) => hitMock(limits),
}));
// The reviewer's attack: the address's reverse DNS says crawl-x.googlebot.com and the forward lookup fails. Nothing may call DNS at all.
const dnsReverse = vi.fn(async () => ['crawl-x.googlebot.com']);
const dnsLookup = vi.fn(async () => Promise.reject(Object.assign(new Error('nf'), { code: 'ENOTFOUND' })));
vi.mock('node:dns/promises', () => ({ reverse: dnsReverse, lookup: dnsLookup, default: { reverse: dnsReverse, lookup: dnsLookup } }));
// Member sessions: getClaims answers by the cookie value (a real check verifies the JWT signature; here the value names the outcome).
vi.mock('@supabase/ssr', () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: { getAll: () => { name: string; value: string }[] } }) => ({
    auth: {
      getClaims: async () => {
        const v = opts.cookies.getAll().find((c) => c.name.startsWith('sb-'))?.value ?? '';
        if (v === 'member') return { data: { claims: { sub: 'u1', app_metadata: { products: ['holler'] } } } };
        if (v === 'other-product') return { data: { claims: { sub: 'u2', app_metadata: { products: ['clovermap'] } } } };
        if (v === 'slow') return new Promise(() => {});
        return { data: null, error: new Error('invalid JWT') };
      },
    },
  }),
}));
// The sitemap's loaders mark their cache lifetime; outside a Next build that call throws, so it is a no-op here.
vi.mock('next/cache', async (orig) => ({ ...(await orig<typeof import('next/cache')>()), cacheLife: () => {}, cacheTag: () => {} }));
const headersMock = vi.fn(async () => new Headers());
vi.mock('next/headers', async (orig) => ({ ...(await orig<typeof import('next/headers')>()), headers: () => headersMock() }));

const SECRET = 'p'.repeat(40);
const ON = {
  HOLLER_HARDENING_ENABLED: '1',
  VERCEL_GIT_COMMIT_SHA: 'abcdef0123456789',
  HOLLER_PROVENANCE_SECRET: SECRET,
  CRON_SECRET: 'test-secret',
  VERCEL: '',
};
/** The member check reads these at call time (lib/hardening/member.ts); lib/env.ts never sees them, so no loader reaches a network. */
function supabaseEnv() {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
}
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BINGBOT_UA = 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)';
const APPLEBOT_UA = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/605.1.15 (Applebot/0.1)';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36';
const DOC = { 'sec-fetch-dest': 'document', accept: 'text/html,application/xhtml+xml' };

beforeEach(async () => {
  for (const [k, v] of Object.entries(ON)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));
  hitMock.mockReset();
  hitMock.mockImplementation(async () => 'allowed');
  dnsReverse.mockClear();
  dnsLookup.mockClear();
  headersMock.mockReset();
  headersMock.mockImplementation(async () => new Headers());
  (await import('@/lib/hardening/crawlers')).resetCrawlerTable();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const html = (node: unknown) => renderToStaticMarkup(createElement('div', null, node as never)).replace(/></g, '>\n<');
const offSnap = (name: string) => readFileSync(new URL(`./__snapshots__/off/${name}`, import.meta.url), 'utf8');
const stripMarkers = (s: string) => s.replace(/ data-holler-ref="[^"]*"/g, '').replace(/ data-hr="[^"]*"/g, '');
const req = (path: string, ip: string, ua: string, extra: Record<string, string> = DOC) =>
  new NextRequest(`https://localholler.com${path}`, { headers: { 'user-agent': ua, 'x-forwarded-for': ip, ...extra } });
const pageKeys = () => hitMock.mock.calls.flatMap((c) => c[0]).filter((l) => l.key.startsWith('page'));

describe('the switch', () => {
  it('has three modes: on for 1, true, on, yes; log for "log"; off for anything else', async () => {
    const { hardeningMode, hardeningEnabled } = await import('@/lib/hardening/switch');
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(hardeningMode(v)).toBe('on');
    for (const v of ['log', ' LOG ']) expect(hardeningMode(v)).toBe('log');
    for (const v of ['', '0', 'false', 'off', 'enabled', 'logging']) expect(hardeningMode(v)).toBe('off');
    expect(hardeningEnabled('log')).toBe(false);
  });

  it('both variables are listed in lib/env.ts, .env.example and LAUNCH.md, and neither is a client switch', () => {
    for (const name of ['HOLLER_HARDENING_ENABLED', 'HOLLER_PROVENANCE_SECRET']) {
      expect(readFileSync('lib/env.ts', 'utf8')).toContain(`'${name}'`);
      expect(readFileSync('.env.example', 'utf8')).toMatch(new RegExp(`^${name}=$`, 'm'));
      expect(readFileSync('LAUNCH.md', 'utf8')).toContain(name);
      expect(readFileSync('lib/build-switches.ts', 'utf8')).not.toContain(name);
    }
  });
});

describe('crawler verification by the published IP lists', () => {
  it('parses IPv4 and IPv6 ranges and matches addresses', async () => {
    const { parseRange, inRanges } = await import('@/lib/hardening/crawlers');
    const r = ['66.249.64.0/19', '2001:4860:4801::/48', '10.0.0.0/8'].map((c) => parseRange(c)!);
    expect(inRanges('66.249.66.1', r)).toBe(true);
    expect(inRanges('66.249.96.1', r)).toBe(false);
    expect(inRanges('2001:4860:4801:10::1', r)).toBe(true);
    expect(inRanges('2001:4860:4802::1', r)).toBe(false);
    expect(inRanges('::ffff:66.249.66.1', r)).toBe(true);
    expect(inRanges('not-an-ip', r)).toBe(false);
    expect(parseRange('1.2.3.4/33')).toBeNull();
    expect(parseRange('nonsense')).toBeNull();
  });

  it('a real Googlebot address (66.249.66.1) verifies from the bundled snapshot, with no live fetch and no DNS', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { verifiedCrawler } = await import('@/lib/hardening/crawlers');
    expect(verifiedCrawler('66.249.66.1', GOOGLEBOT_UA)?.id).toBe('googlebot');
    expect(verifiedCrawler('2001:4860:4801:2::1', GOOGLEBOT_UA)?.vendor).toBe('google');
    expect(verifiedCrawler('157.55.39.1', BINGBOT_UA)?.id).toBe('bingbot');
    expect(verifiedCrawler('17.58.98.1', APPLEBOT_UA)?.id).toBe('applebot');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(dnsReverse).not.toHaveBeenCalled();
  });

  it('the spoof attack: a Googlebot User-Agent from an address outside the ranges is a visitor, whatever its reverse DNS says', async () => {
    const { verifiedCrawler } = await import('@/lib/hardening/crawlers');
    expect(verifiedCrawler('198.51.100.9', GOOGLEBOT_UA)).toBeNull();
    expect(verifiedCrawler('34.1.2.3', GOOGLEBOT_UA)).toBeNull();
    // The user agent must name the vendor too: a browser on a Google address is a visitor, and Bingbot's name on Google's range fails.
    expect(verifiedCrawler('66.249.66.1', BROWSER_UA)).toBeNull();
    expect(verifiedCrawler('66.249.66.1', BINGBOT_UA)).toBeNull();
    hitMock.mockImplementation(async () => 'limited');
    const { proxy } = await import('../../proxy');
    const res = await proxy(req('/local/georgia/atlanta-ga', '198.51.100.9', GOOGLEBOT_UA));
    expect(res.status).toBe(429);
    expect(pageKeys()).toHaveLength(1);
    expect(dnsReverse).not.toHaveBeenCalled();
    expect(dnsLookup).not.toHaveBeenCalled();
  });

  it('a live refresh replaces a list; a failed one keeps the bundled copy and is not retried for an hour; old live copies expire', async () => {
    const c = await import('@/lib/hardening/crawlers');
    let now = Date.parse('2026-12-02T12:00:00Z');
    const ok = vi.fn(async (url: string) => ({
      ok: !url.includes('duckduckbot'),
      status: url.includes('duckduckbot') ? 404 : 200,
      json: async () => ({ creationTime: '2026-12-02T00:00:00.000000', prefixes: url.includes('googlebot.json') ? [{ ipv4Prefix: '192.0.2.0/24' }] : [{ ipv6Prefix: '2001:db8::/32' }] }),
    }));
    const res = await c.refreshCrawlerRanges(ok, () => now);
    expect(res.find((r) => r.id === 'googlebot')).toMatchObject({ ok: true, source: 'live', count: 1 });
    expect(res.find((r) => r.id === 'duckduckbot')).toMatchObject({ ok: false, source: 'bundled', error: 'HTTP 404' });
    expect(c.verifiedCrawler('192.0.2.7', GOOGLEBOT_UA, now)?.id).toBe('googlebot');
    // The live googlebot copy replaced the seed, so the seed block no longer verifies; the other Google copies are IPv6 only here.
    expect(c.verifiedCrawler('66.249.66.1', GOOGLEBOT_UA, now)).toBeNull();
    now += 30 * 60_000;
    expect(c.dueForRefresh(now)).toBe(false);
    now += 31 * 60_000;
    expect(c.dueForRefresh(now)).toBe(true);
    now += 48 * 3_600_000;
    expect(c.verifiedCrawler('192.0.2.7', GOOGLEBOT_UA, now)).toBeNull();
    expect(c.verifiedCrawler('66.249.66.1', GOOGLEBOT_UA, now)?.id).toBe('googlebot');
  });

  it('the background refresh runs only on Vercel, never twice at once', async () => {
    const c = await import('@/lib/hardening/crawlers');
    expect(c.maybeRefreshInBackground(Date.now(), false)).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    const p = c.maybeRefreshInBackground(Date.now(), true);
    expect(p).not.toBeNull();
    expect(c.maybeRefreshInBackground(Date.now(), true)).toBeNull();
    await p;
  });

  it('the old DNS module is gone', () => {
    expect(() => readFileSync('lib/hardening/bots.ts', 'utf8')).toThrow();
    for (const f of ['lib/hardening/crawlers.ts', 'lib/hardening/page-limit.ts', 'lib/check/limit.ts', 'proxy.ts']) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/node:dns|from 'dns'/);
    }
  });
});

describe('the public page limit (proxy.ts)', () => {
  it('600 page loads per 10 minutes per address, IPv6 by /64', async () => {
    const { proxy } = await import('../../proxy');
    await proxy(req('/storms', '2001:db8:abcd:12:1:2:3:4', BROWSER_UA));
    await proxy(req('/storms', '2001:db8:abcd:12:ffff::9', BROWSER_UA));
    await proxy(req('/storms', '2001:db8:abcd:13::1', BROWSER_UA));
    const keys = pageKeys();
    expect(keys[0]).toMatchObject({ max: 600, windowSeconds: 600 });
    expect(keys[0].key).toBe(keys[1].key);
    expect(keys[2].key).not.toBe(keys[0].key);
  });

  it('a verified Googlebot, Bingbot or Applebot is never limited and never counted, even when the counter says limited', async () => {
    hitMock.mockImplementation(async () => 'limited');
    const { proxy } = await import('../../proxy');
    for (let i = 0; i < 50; i++) {
      const res = await proxy(req('/local/georgia/atlanta-ga', '66.249.66.1', GOOGLEBOT_UA));
      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    }
    expect((await proxy(req('/storms', '157.55.39.1', BINGBOT_UA))).headers.get('x-middleware-next')).toBe('1');
    expect((await proxy(req('/for/roofing', '17.58.98.1', APPLEBOT_UA))).headers.get('x-middleware-next')).toBe('1');
    expect(hitMock).not.toHaveBeenCalled();
  });

  it("a signed-in Holler member is never limited; a forged cookie, another product's account or a slow check is counted", async () => {
    supabaseEnv();
    hitMock.mockImplementation(async () => 'limited');
    const { proxy } = await import('../../proxy');
    const member = await proxy(req('/local/georgia/atlanta-ga', '203.0.113.7', BROWSER_UA, { ...DOC, cookie: 'sb-abcd-auth-token=member' }));
    expect(member.headers.get('x-middleware-next')).toBe('1');
    expect(member.headers.get('set-cookie')).toBeNull();
    expect(hitMock).not.toHaveBeenCalled();
    for (const v of ['forged', 'other-product', 'slow']) {
      const res = await proxy(req('/local/georgia/atlanta-ga', '203.0.113.7', BROWSER_UA, { ...DOC, cookie: `sb-abcd-auth-token=${v}` }));
      expect(res.status, v).toBe(429);
    }
  });

  it('prefetches and soft navigations count a tenth (a separate budget ten times larger); scripts and page loads count in full', async () => {
    const { proxy } = await import('../../proxy');
    const { requestKind } = await import('@/lib/hardening/page-limit');
    await proxy(req('/local/georgia', '203.0.113.8', BROWSER_UA, { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors', accept: '*/*' }));
    await proxy(req('/local/georgia', '203.0.113.8', BROWSER_UA, { 'sec-purpose': 'prefetch' }));
    await proxy(req('/local/georgia', '203.0.113.8', BROWSER_UA));
    await proxy(req('/local/georgia', '203.0.113.8', 'curl/8.5.0', { accept: '*/*' }));
    expect(pageKeys().map((l) => l.max)).toEqual([6000, 6000, 600, 600]);
    expect(requestKind(new Request('https://localholler.com/local?_rsc=abc'))).toBe('prefetch');
    expect(requestKind(new Request('https://localholler.com/local', { headers: { rsc: '1' } }))).toBe('prefetch');
  });

  it('over the limit: a 429 with Retry-After, noindex and no-store, in English and Spanish', async () => {
    hitMock.mockImplementation(async () => 'limited');
    const { proxy } = await import('../../proxy');
    const res = await proxy(req('/local/georgia/atlanta-ga', '203.0.113.9', BROWSER_UA));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('600');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain('Too many pages in a short time');
    expect(body).toContain('Members who are signed in are never limited.');
    expect(body).toContain('<div lang="es">');
    expect(body).toContain('Demasiadas páginas en poco tiempo');
    expect(body).not.toMatch(/\u2014|\bleads?\b/);
  });

  it('fails open: a counter error, a throw or a counter slower than 150 ms serves the page', async () => {
    const { gatePublicPage, PAGE_LIMIT_TIMEOUT_MS } = await import('@/lib/hardening/page-limit');
    expect(PAGE_LIMIT_TIMEOUT_MS).toBe(150);
    const r = new Request('https://localholler.com/storms', { headers: { 'user-agent': BROWSER_UA, 'x-forwarded-for': '203.0.113.10' } });
    expect(await gatePublicPage(r, { hit: async () => 'error' })).toBe('allowed');
    expect(await gatePublicPage(r, { hit: async () => Promise.reject(new Error('down')) })).toBe('allowed');
    expect(await gatePublicPage(r, { hit: () => new Promise(() => {}), timeoutMs: 10 })).toBe('allowed');
  });

  it('log mode: nobody is limited; a would-be 429 is recorded per day and per address bucket', async () => {
    vi.stubEnv('HOLLER_HARDENING_ENABLED', 'log');
    hitMock.mockImplementation(async (ls) => (ls[0].key.startsWith('hardening-log:') ? 'allowed' : 'limited'));
    const { proxy } = await import('../../proxy');
    const waits: Promise<unknown>[] = [];
    const res = await proxy(req('/local/georgia/atlanta-ga', '203.0.113.11', BROWSER_UA), { waitUntil: (p: Promise<unknown>) => waits.push(p) } as never);
    expect(res.headers.get('x-middleware-next')).toBe('1');
    await Promise.all(waits);
    const logged = hitMock.mock.calls.flatMap((c) => c[0]).filter((l) => l.key.startsWith('hardening-log:'));
    expect(logged.map((l) => l.key.replace(/[0-9a-f]{32}$/, 'H'))).toEqual(['hardening-log:page:2026-12-02', 'hardening-log:page-bucket:2026-12-02:H']);
  });

  it('guides, unknown slugs and member pages are not counted', async () => {
    const { proxy } = await import('../../proxy');
    await proxy(req('/guides/pay-per-lead-vs-flat-fee-alerts', '203.0.113.12', BROWSER_UA));
    expect((await proxy(req('/local/georgia/nowhere-xx', '203.0.113.12', BROWSER_UA))).status).toBe(404);
    expect(hitMock).not.toHaveBeenCalled();
  });
});

describe('the free check limit (/check, /es/check, /api/m/check) and the coverage action', () => {
  const call = async (ip: string, headers: Record<string, string> = {}) =>
    (await import('../../app/api/m/check/route')).GET(new Request('https://localholler.com/api/m/check?zip=30303&trade=roofing', { headers: { 'x-forwarded-for': ip, 'user-agent': BROWSER_UA, ...headers } }));

  it('on: 15 a minute and 120 an hour per /64, with Retry-After when limited', async () => {
    await call('2001:db8:1:2:3:4:5:6');
    await call('2001:db8:1:2:aaaa::1');
    const [a, b] = hitMock.mock.calls.map((c) => c[0]);
    expect(a.map((l) => [l.max, l.windowSeconds])).toEqual([[15, 60], [120, 3600]]);
    expect(a.map((l) => l.key)).toEqual(b.map((l) => l.key));
    hitMock.mockImplementation(async () => 'limited');
    const res = await call('203.0.113.20');
    expect(res.headers.get('retry-after')).toBe('60');
    expect(JSON.parse(await res.text())).toMatchObject({ ok: true, mode: 'limited', groups: [] });
  });

  it('a verified Googlebot and a signed-in member are never limited; a spoofed Googlebot is', async () => {
    supabaseEnv();
    const { gateCheck } = await import('@/lib/check/limit');
    const limited = vi.fn(async () => 'limited' as const);
    expect(await gateCheck('66.249.66.1', limited, { headers: new Headers({ 'user-agent': GOOGLEBOT_UA }) })).toBe('allowed');
    expect(await gateCheck('203.0.113.21', limited, { headers: new Headers({ cookie: 'sb-abcd-auth-token=member' }) })).toBe('allowed');
    expect(limited).not.toHaveBeenCalled();
    expect(await gateCheck('198.51.100.9', limited, { headers: new Headers({ 'user-agent': GOOGLEBOT_UA }) })).toBe('limited');
  });

  it("the app's Bearer token counts as a member session", async () => {
    const { isSignedInMember } = await import('@/lib/hardening/member');
    const deps = { claimsFromCookies: async () => null, claimsFromToken: async (t: string) => (t === 'good' ? { sub: 'u', app_metadata: { products: ['holler'] } } : null) };
    expect(await isSignedInMember(new Headers({ authorization: 'Bearer good' }), deps)).toBe(true);
    expect(await isSignedInMember(new Headers({ authorization: 'Bearer bad' }), deps)).toBe(false);
    expect(await isSignedInMember(new Headers(), deps)).toBe(false);
  });

  it('log: the limit that runs today decides; the hourly per-/64 limit is counted on the side and recorded', async () => {
    vi.stubEnv('HOLLER_HARDENING_ENABLED', 'log');
    const { gateCheck, checkIpLimit } = await import('@/lib/check/limit');
    const hits: L[][] = [];
    const fn = async (ls: L[]) => (hits.push(ls), ls[0].key.startsWith('check-hour') ? ('limited' as const) : ('allowed' as const));
    expect(await gateCheck('203.0.113.22', fn, { headers: new Headers() })).toBe('allowed');
    expect(hits[0]).toEqual([checkIpLimit('203.0.113.22')]);
    expect(hits[1][0]).toMatchObject({ max: 120, windowSeconds: 3600 });
    expect(hits[2].map((l) => l.key.split(':').slice(0, 2).join(':'))).toEqual(['hardening-log:check', 'hardening-log:check-bucket']);
  });

  it('profileCoverageAction: over the hourly budget a signed-out caller gets null; a member always gets the answer', async () => {
    supabaseEnv();
    const { profileCoverageAction } = await import('@/lib/check/profile-coverage-action');
    headersMock.mockImplementation(async () => new Headers({ 'x-forwarded-for': '203.0.113.23' }));
    const allowed = await profileCoverageAction('30303', ['roofing'], 'en');
    expect(allowed).not.toBeNull();
    hitMock.mockImplementation(async () => 'limited');
    expect(await profileCoverageAction('30303', ['roofing'], 'en')).toBeNull();
    headersMock.mockImplementation(async () => new Headers({ 'x-forwarded-for': '203.0.113.23', cookie: 'sb-abcd-auth-token=member' }));
    expect(await profileCoverageAction('30303', ['roofing'], 'en')).toEqual(allowed);
  });

  it('the check still caps what it returns (20 records)', async () => {
    const body = JSON.parse(await (await call('203.0.113.30')).text()) as { groups: { items: unknown[] }[] };
    expect(body.groups.reduce((s, g) => s + g.items.length, 0)).toBeLessThanOrEqual(20);
  });
});

describe('public pages with the switch on', () => {
  it('the city page: same metadata, same HTML apart from the hidden markers', async () => {
    const mod = await import('../../app/local/[state]/[city]/page');
    const params = Promise.resolve({ state: 'georgia', city: 'atlanta-ga' });
    const out = `${JSON.stringify(await mod.generateMetadata({ params }), null, 1)}\n${html(await mod.default({ params }))}\n`;
    expect(out).toContain('data-holler-ref="hlr1-abcdef012345"');
    expect((out.match(/ data-hr="abcdef012345\.[0-9a-f]{10}"/g) ?? []).length).toBe(8);
    expect(stripMarkers(out)).toBe(offSnap('city.txt'));
  });

  it('no provenance key (or a short one): no marker of either kind', async () => {
    const mod = await import('../../app/local/[state]/[city]/page');
    const params = Promise.resolve({ state: 'georgia', city: 'atlanta-ga' });
    for (const v of ['', 'short-secret']) {
      vi.stubEnv('HOLLER_PROVENANCE_SECRET', v);
      const out = `${JSON.stringify(await mod.generateMetadata({ params }), null, 1)}\n${html(await mod.default({ params }))}\n`;
      expect(out).toBe(offSnap('city.txt'));
    }
  });

  it('the markers are keyed with HOLLER_PROVENANCE_SECRET, not CRON_SECRET', async () => {
    const { recordMarker, markerMatches } = await import('@/lib/hardening/provenance');
    const m = recordMarker(1234)!;
    expect(markerMatches(m, 1234, SECRET)).toBe(true);
    expect(markerMatches(m, 1235, SECRET)).toBe(false);
    expect(markerMatches(m, 1234, 'test-secret')).toBe(false);
    vi.stubEnv('CRON_SECRET', 'rotated');
    expect(recordMarker(1234)).toBe(m);
    expect(readFileSync('lib/hardening/provenance.ts', 'utf8')).not.toMatch(/process\.env\.CRON_SECRET/);
  });

  it('a weekly page: 8 records per section instead of 25, the full count, the same metadata and structured data', async () => {
    const mod = await import('../../app/local/[state]/[city]/week/[week]/page');
    const params = Promise.resolve({ state: 'georgia', city: 'atlanta-ga', week: '2026-11-23' });
    const meta = JSON.stringify(await mod.generateMetadata({ params }), null, 1);
    const body = html(await mod.default({ params }));
    const off = offSnap('week.txt');
    expect(off.startsWith(`${meta}\n`)).toBe(true);
    expect((body.match(/ data-hr="/g) ?? []).length).toBe(8);
    expect(body).toContain('Showing the 8 most recent of 60.');
    const ld = (s: string) => [...s.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(ld(body)).toEqual(ld(off));
    expect(ld(body).length).toBeGreaterThan(0);
  });

  it('log mode changes no page: the city page, the weekly page and the Terms are the off pages', async () => {
    vi.stubEnv('HOLLER_HARDENING_ENABLED', 'log');
    const city = await import('../../app/local/[state]/[city]/page');
    const p1 = Promise.resolve({ state: 'georgia', city: 'atlanta-ga' });
    expect(`${JSON.stringify(await city.generateMetadata({ params: p1 }), null, 1)}\n${html(await city.default({ params: p1 }))}\n`).toBe(offSnap('city.txt'));
    const week = await import('../../app/local/[state]/[city]/week/[week]/page');
    const p2 = Promise.resolve({ state: 'georgia', city: 'atlanta-ga', week: '2026-11-23' });
    expect(`${JSON.stringify(await week.generateMetadata({ params: p2 }), null, 1)}\n${html(await week.default({ params: p2 }))}\n`).toBe(offSnap('week.txt'));
    const terms = await import('../../app/terms/page');
    expect(`${JSON.stringify(terms.metadata, null, 1)}\n${html(terms.default())}\n`).toBe(offSnap('terms.txt'));
  });

  it('the Terms page: the clause in English and Spanish, the members carve-out, "solicitudes", the later of the two dates', async () => {
    const mod = await import('../../app/terms/page');
    const out = html(mod.default());
    expect(out).toContain('Copying, scraping and republishing');
    expect(out).toContain('Members may copy, print or save individual records for their own business');
    expect(out).toContain('<div lang="es"');
    expect(out).toContain('repartiendo solicitudes entre muchas direcciones');
    expect(out).not.toContain('pedidos');
    expect(out).toContain('Los miembros pueden copiar, imprimir o guardar registros sueltos');
    const { laterDate, termsUpdatedWithClause, TERMS_UPDATED, TERMS_COPYING_CLAUSE_DATE } = await import('@/lib/legal/pages');
    expect(out).toContain(termsUpdatedWithClause());
    expect(termsUpdatedWithClause()).toBe(laterDate(TERMS_UPDATED, TERMS_COPYING_CLAUSE_DATE));
    expect(laterDate('November 23, 2026', 'December 4, 2026')).toBe('December 4, 2026');
    expect(laterDate('January 9, 2027', 'December 4, 2026')).toBe('January 9, 2027');
    expect(readFileSync('app/terms/page.tsx', 'utf8')).not.toMatch(/'December 4, 2026'/);
    const section = out.slice(out.indexOf('Copying, scraping'), out.indexOf('Other companies'));
    expect(section).not.toMatch(/\u2014|\bleads?\b|guarantee|you will win|knock doors|canvass/i);
    expect(JSON.stringify(mod.metadata)).toBe(JSON.stringify(JSON.parse(offSnap('terms.txt').split('\n<div>')[0])));
  });
});

describe('crawler files are unchanged with the switch on', () => {
  it('robots.txt keeps search engines and AI crawlers allowed', async () => {
    const mod = await import('../../app/robots');
    expect(`${JSON.stringify(mod.default(), null, 1)}\n`).toBe(offSnap('robots.txt'));
  });

  it('llms.txt is the same summary-only text (no record rows)', async () => {
    const mod = await import('../../app/llms.txt/route');
    const res = mod.GET();
    const out = `${res.status} ${JSON.stringify([...res.headers.entries()])}\n${await res.text()}`;
    expect(out).toBe(offSnap('llms.txt'));
    expect(out).not.toMatch(/data\.example\.gov|"id":/);
  });

  it('the sitemap route (app/sitemap.ts) answers the same entries on, on log and off', async () => {
    // No database here: the route lists its static, state and guide pages, the part of the sitemap every build carries.
    const mod = await import('../../app/sitemap');
    const on = JSON.stringify(await mod.default());
    expect(JSON.parse(on).length).toBeGreaterThan(10);
    vi.stubEnv('HOLLER_HARDENING_ENABLED', 'log');
    expect(JSON.stringify(await mod.default())).toBe(on);
    vi.stubEnv('HOLLER_HARDENING_ENABLED', '');
    expect(JSON.stringify(await mod.default())).toBe(on);
  });
});

describe('the health email lines', () => {
  it('crawler list freshness: fresh lists, a failed one on the seed, a stale vendor file', async () => {
    const { crawlerListLine } = await import('@/lib/hardening/health');
    const now = Date.parse('2026-12-02T12:00:00Z');
    const line = crawlerListLine(
      [
        { id: 'googlebot', ok: true, count: 300, creationTime: '2026-12-01T00:00:00Z', source: 'live', seed: false },
        { id: 'duckduckbot', ok: false, count: 0, creationTime: null, source: 'bundled', seed: true, error: 'HTTP 404' },
        { id: 'bingbot', ok: true, count: 20, creationTime: '2026-10-01T00:00:00Z', source: 'live', seed: false },
      ],
      now,
    );
    expect(line).toBe(
      'Crawler IP lists: 1 of 3 read fresh from the vendors today; duckduckbot not read (HTTP 404), using the bundled copy (still the seed: run npm run crawler-ranges:refresh and commit); bingbot read but the vendor file is 62 days old.',
    );
  });

  it('over-limit counts per surface, yesterday and today, and says nobody was limited in log mode', async () => {
    const { overLimitLines } = await import('@/lib/hardening/health');
    const now = Date.parse('2026-12-02T12:00:00Z');
    const rows = [
      { key: 'hardening-log:page:2026-12-01', count: 40 },
      { key: 'hardening-log:page-bucket:2026-12-01:aa', count: 30 },
      { key: 'hardening-log:page-bucket:2026-12-01:bb', count: 10 },
      { key: 'hardening-log:check:2026-12-02', count: 3 },
      { key: 'hardening-log:check-bucket:2026-12-02:cc', count: 3 },
    ];
    expect(overLimitLines(rows, 'log', now)).toEqual([
      'Hardening log mode (nobody was limited): record page (/local, /for, /storms) requests over the limit: yesterday 40 from 2 addresses, today so far 0 from 0 addresses.',
      'Hardening log mode (nobody was limited): free check requests over the limit: yesterday 0 from 0 addresses, today so far 3 from 1 address.',
    ]);
  });

  it('the health cron adds the lines only when the switch is log or on', () => {
    const src = readFileSync('app/api/cron/health/route.ts', 'utf8');
    expect(src).toContain("if (hardeningMode() !== 'off') report.watch.unshift(...(await hardeningHealthLines(admin, hardeningMode())));");
  });

  it('hardeningHealthLines reads the counters and never throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })));
    const { hardeningHealthLines } = await import('@/lib/hardening/health');
    const chain = { select: () => chain, like: () => chain, gte: () => chain, limit: async () => ({ data: [{ key: 'hardening-log:page:2026-12-02', count: 5 }], error: null }) };
    const lines = await hardeningHealthLines({ from: () => chain } as never, 'on', Date.parse('2026-12-02T12:00:00Z'));
    expect(lines[0]).toMatch(/^Crawler IP lists: 0 of 9 read fresh/);
    expect(lines[1]).toContain('Hardening on: record page');
    expect(lines[1]).toContain('today so far 5 from 0 addresses');
    const broken = { from: () => ({ select: () => { throw new Error('x'); } }) };
    expect((await hardeningHealthLines(broken as never, 'log'))[1]).toBe('Hardening: the over-limit counters could not be read.');
    expect(await hardeningHealthLines(broken as never, 'off')).toEqual([]);
  });
});
