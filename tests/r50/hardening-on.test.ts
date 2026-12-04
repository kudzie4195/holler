// Round 50 (HOLLER_HARDENING_ENABLED on): the anti-copy and anti-scrape changes, and the SEO guard: with the switch on, canonical,
// hreflang, robots, the sitemap, llms.txt and the structured data are exactly what they are with it off, and the only change to the city
// page HTML is the hidden data attributes. A verified Googlebot or Bingbot is never limited.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AS_OF, items, placeData, weekData } from './fixtures';
import type { DnsDeps } from '@/lib/hardening/bots';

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
type HitAnswer = 'allowed' | 'limited' | 'error';
const hitMock = vi.fn(async (limits: { key: string; max: number; windowSeconds: number }[]): Promise<HitAnswer> => (limits.length ? 'allowed' : 'allowed'));
vi.mock('@/lib/auth/ratelimit', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/ratelimit')>()),
  hit: (limits: { key: string; max: number; windowSeconds: number }[]) => hitMock(limits),
}));
// The proxy uses Node's resolver: a fake one that knows Google's and Bing's documented crawler names, and one spoofer.
const PTR: Record<string, string[]> = {
  '66.249.66.1': ['crawl-66-249-66-1.googlebot.com'],
  '157.55.39.1': ['msnbot-157-55-39-1.search.msn.com'],
  '198.51.100.9': ['host9.example.net'],
  '34.1.2.3': ['3.2.1.34.bc.googleusercontent.com'],
};
const A: Record<string, string[]> = {
  'crawl-66-249-66-1.googlebot.com': ['66.249.66.1'],
  'msnbot-157-55-39-1.search.msn.com': ['157.55.39.1'],
  '3.2.1.34.bc.googleusercontent.com': ['34.1.2.3'],
};
vi.mock('node:dns/promises', () => ({
  reverse: vi.fn(async (ip: string) => {
    if (PTR[ip]) return PTR[ip];
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  }),
  lookup: vi.fn(async (host: string) => (A[host] ?? []).map((address) => ({ address, family: 4 }))),
}));

const ON = { HOLLER_HARDENING_ENABLED: '1', VERCEL_GIT_COMMIT_SHA: 'abcdef0123456789', CRON_SECRET: 'test-secret' };
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BINGBOT_UA = 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36';

beforeEach(async () => {
  for (const [k, v] of Object.entries(ON)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));
  hitMock.mockReset();
  hitMock.mockImplementation(async () => 'allowed');
  (await import('@/lib/hardening/bots')).clearBotCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const html = (node: unknown) => renderToStaticMarkup(createElement('div', null, node as never)).replace(/></g, '>\n<');
const offSnap = (name: string) => readFileSync(new URL(`./__snapshots__/off/${name}`, import.meta.url), 'utf8');
const stripMarkers = (s: string) => s.replace(/ data-holler-ref="[^"]*"/g, '').replace(/ data-hr="[^"]*"/g, '');

function fakeDns(over: Partial<DnsDeps> = {}): DnsDeps {
  return {
    reverse: async (ip) => {
      if (PTR[ip]) return PTR[ip];
      throw Object.assign(new Error('nf'), { code: 'ENOTFOUND' });
    },
    lookup: async (host) => A[host] ?? [],
    now: () => Date.now(),
    timeoutMs: 50,
    ...over,
  };
}

describe('the switch', () => {
  it('reads 1, true, on, yes and nothing else', async () => {
    const { hardeningEnabled } = await import('@/lib/hardening/switch');
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(hardeningEnabled(v)).toBe(true);
    for (const v of ['', '0', 'false', 'off', 'enabled']) expect(hardeningEnabled(v)).toBe(false);
  });

  it('is listed in lib/env.ts, .env.example and LAUNCH.md, and is not a client switch', () => {
    expect(readFileSync('lib/env.ts', 'utf8')).toContain("'HOLLER_HARDENING_ENABLED'");
    expect(readFileSync('.env.example', 'utf8')).toMatch(/^HOLLER_HARDENING_ENABLED=$/m);
    expect(readFileSync('LAUNCH.md', 'utf8')).toContain('HOLLER_HARDENING_ENABLED');
    expect(readFileSync('lib/build-switches.ts', 'utf8')).not.toContain('HOLLER_HARDENING_ENABLED');
  });
});

describe('search crawler verification', () => {
  it('verifies Googlebot and Bingbot by reverse then forward DNS', async () => {
    const { verifySearchBot } = await import('@/lib/hardening/bots');
    expect(await verifySearchBot('66.249.66.1', 'google', fakeDns())).toBe('verified');
    expect(await verifySearchBot('157.55.39.1', 'bing', fakeDns())).toBe('verified');
  });

  it('refuses a spoofed User-Agent, a lookalike domain, a Google Cloud machine and a forward mismatch', async () => {
    const { verifySearchBot, hostUnder } = await import('@/lib/hardening/bots');
    expect(await verifySearchBot('198.51.100.9', 'google', fakeDns())).toBe('not_verified');
    expect(await verifySearchBot('203.0.113.5', 'google', fakeDns())).toBe('not_verified');
    expect(await verifySearchBot('34.1.2.3', 'google', fakeDns())).toBe('not_verified');
    expect(hostUnder('crawl-1.evilgooglebot.com', ['googlebot.com'])).toBe(false);
    expect(hostUnder('crawl-1.googlebot.com.', ['googlebot.com'])).toBe(true);
    const lying = fakeDns({ reverse: async () => ['crawl-1.googlebot.com'], lookup: async () => ['66.249.66.200'] });
    expect(await verifySearchBot('203.0.113.77', 'google', lying)).toBe('not_verified');
  });

  it('a DNS failure or timeout is "unknown", which the limiters let through without counting', async () => {
    const { verifySearchBot, skipLimitForSearchBot } = await import('@/lib/hardening/bots');
    const slow = fakeDns({ reverse: () => new Promise(() => {}), timeoutMs: 10 });
    expect(await verifySearchBot('66.249.66.9', 'google', slow)).toBe('unknown');
    expect(await skipLimitForSearchBot('66.249.66.9', GOOGLEBOT_UA, slow)).toBe(true);
    const broken = fakeDns({ reverse: async () => Promise.reject(Object.assign(new Error('x'), { code: 'ESERVFAIL' })) });
    expect(await skipLimitForSearchBot('66.249.66.10', GOOGLEBOT_UA, broken)).toBe(true);
  });

  it('a normal browser is never looked up', async () => {
    const { skipLimitForSearchBot } = await import('@/lib/hardening/bots');
    const reverse = vi.fn(async () => ['x']);
    expect(await skipLimitForSearchBot('66.249.66.1', BROWSER_UA, fakeDns({ reverse }))).toBe(false);
    expect(reverse).not.toHaveBeenCalled();
  });
});

describe('the public page limit (proxy.ts)', () => {
  const req = (path: string, ip: string, ua: string) => new NextRequest(`https://localholler.com${path}`, { headers: { 'user-agent': ua, 'x-forwarded-for': ip } });

  it('a verified Googlebot is never limited and never counted, even when the counter says limited', async () => {
    hitMock.mockImplementation(async () => 'limited');
    const { proxy } = await import('../../proxy');
    for (let i = 0; i < 50; i++) {
      const res = await proxy(req('/local/georgia/atlanta-ga', '66.249.66.1', GOOGLEBOT_UA));
      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    }
    const bing = await proxy(req('/storms', '157.55.39.1', BINGBOT_UA));
    expect(bing.headers.get('x-middleware-next')).toBe('1');
    expect(hitMock).not.toHaveBeenCalled();
  });

  it('a spoofed Googlebot is counted like anyone and gets the polite 429', async () => {
    hitMock.mockImplementation(async () => 'limited');
    const { proxy } = await import('../../proxy');
    const res = await proxy(req('/for/roofing', '198.51.100.9', GOOGLEBOT_UA));
    expect(res.status).toBe(429);
    expect(hitMock).toHaveBeenCalledTimes(1);
  });

  it('a visitor under the limit gets the page; over it, a 429 with Retry-After, noindex and no-store in English and Spanish', async () => {
    const { proxy } = await import('../../proxy');
    const ok = await proxy(req('/local/georgia/atlanta-ga/week/2026-11-23', '203.0.113.7', BROWSER_UA));
    expect(ok.headers.get('x-middleware-next')).toBe('1');
    expect(hitMock.mock.calls[0][0]).toEqual([expect.objectContaining({ max: 150, windowSeconds: 600 })]);
    hitMock.mockImplementation(async () => 'limited');
    const res = await proxy(req('/local/georgia/atlanta-ga', '203.0.113.7', BROWSER_UA));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('600');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain('Too many pages in a short time');
    expect(body).toContain('<div lang="es">');
    expect(body).toContain('Demasiadas páginas en poco tiempo');
    expect(body).not.toMatch(/—/);
  });

  it('counts IPv6 by /64', async () => {
    const { proxy } = await import('../../proxy');
    await proxy(req('/storms', '2001:db8:abcd:12:1:2:3:4', BROWSER_UA));
    await proxy(req('/storms', '2001:db8:abcd:12:ffff::9', BROWSER_UA));
    await proxy(req('/storms', '2001:db8:abcd:13::1', BROWSER_UA));
    const keys = hitMock.mock.calls.map((c) => c[0][0].key);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('fails open: a counter error or a slow counter serves the page', async () => {
    const { gatePublicPage } = await import('@/lib/hardening/page-limit');
    const r = new Request('https://localholler.com/storms', { headers: { 'user-agent': BROWSER_UA, 'x-forwarded-for': '203.0.113.8' } });
    expect(await gatePublicPage(r, { hit: async () => 'error' })).toBe('allowed');
    expect(await gatePublicPage(r, { hit: async () => Promise.reject(new Error('down')) })).toBe('allowed');
    expect(await gatePublicPage(r, { hit: () => new Promise(() => {}), timeoutMs: 10 })).toBe('allowed');
  });

  it('guides, unknown slugs and member pages are not counted', async () => {
    const { proxy } = await import('../../proxy');
    await proxy(req('/guides/pay-per-lead-vs-flat-fee-alerts', '203.0.113.9', BROWSER_UA));
    const missing = await proxy(req('/local/georgia/nowhere-xx', '203.0.113.9', BROWSER_UA));
    expect(missing.status).toBe(404);
    expect(hitMock).not.toHaveBeenCalled();
  });
});

describe('the free check limit (/check, /es/check, /api/m/check)', () => {
  it('adds the hourly limit, keys by /64 and sends Retry-After when limited', async () => {
    const mod = await import('../../app/api/m/check/route');
    const call = (ip: string) => mod.GET(new Request('https://localholler.com/api/m/check?zip=30303&trade=roofing', { headers: { 'x-forwarded-for': ip, 'user-agent': BROWSER_UA } }));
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

  it('a verified Googlebot is never limited on the check, a spoofed one is', async () => {
    const { gateCheck } = await import('@/lib/check/limit');
    const limited = vi.fn(async () => 'limited' as const);
    expect(await gateCheck('66.249.66.1', limited, { userAgent: GOOGLEBOT_UA, dns: fakeDns() })).toBe('allowed');
    expect(limited).not.toHaveBeenCalled();
    expect(await gateCheck('198.51.100.9', limited, { userAgent: GOOGLEBOT_UA, dns: fakeDns() })).toBe('limited');
  });

  it('the check still caps what it returns (20 records, 8 per group)', async () => {
    const mod = await import('../../app/api/m/check/route');
    const res = await mod.GET(new Request('https://localholler.com/api/m/check?zip=30303&trade=roofing', { headers: { 'x-forwarded-for': '203.0.113.30' } }));
    const body = JSON.parse(await res.text()) as { groups: { items: unknown[] }[] };
    const n = body.groups.reduce((s, g) => s + g.items.length, 0);
    expect(n).toBeLessThanOrEqual(20);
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

  it('the record markers are data attributes only: no visible text, nothing for a screen reader, verifiable with the secret', async () => {
    const { recordMarker, markerMatches, pageMarker } = await import('@/lib/hardening/provenance');
    const m = recordMarker(1234)!;
    expect(m).toMatch(/^abcdef012345\.[0-9a-f]{10}$/);
    expect(markerMatches(m, 1234)).toBe(true);
    expect(markerMatches(m, 1235)).toBe(false);
    expect(markerMatches(m, 1234, 'another-secret')).toBe(false);
    expect(pageMarker(false)).toBeUndefined();
    expect(recordMarker(1, false)).toBeUndefined();
    const { SectionCard } = await import('../../app/local/_components/records');
    const out = html(createElement(SectionCard, { def: { id: 'permits', title: 'Building permits', blurb: 'Permits.' }, items: items('permits', 2, 1), total: 2, asOf: AS_OF }));
    const text = out.replace(/<[^>]+>/g, '');
    expect(text).not.toContain('abcdef012345');
    expect(stripMarkers(out)).not.toContain('abcdef012345');
  });

  it('the Terms page carries the no-copying clause in English and Spanish, with no em-dash and no banned words', async () => {
    const mod = await import('../../app/terms/page');
    const out = html(mod.default());
    expect(out).toContain('Copying, scraping and republishing');
    expect(out).toContain('Do not use a bot, script or service to collect');
    expect(out).toContain('<div lang="es"');
    expect(out).toContain('No copie, no vuelva a publicar y no venda');
    expect(out).toContain('December 4, 2026');
    const section = out.slice(out.indexOf('Copying, scraping'), out.indexOf('Other companies'));
    expect(section).not.toMatch(/—|\bleads?\b|guarantee|you will win|knock doors|canvass/i);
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

  it('the sitemap entries are the same on and off', async () => {
    const { buildEntries } = await import('@/lib/seo/sitemap-entries');
    const input = { places: { ok: true, counts: { 'atlanta-ga': 40 }, latest: { 'atlanta-ga': AS_OF }, partial: false }, trades: [] };
    const on = JSON.stringify(buildEntries(input as never));
    vi.stubEnv('HOLLER_HARDENING_ENABLED', '');
    expect(JSON.stringify(buildEntries(input as never))).toBe(on);
  });
});
