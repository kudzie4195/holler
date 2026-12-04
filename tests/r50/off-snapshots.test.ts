// Round 50 (anti-copy and anti-scrape hardening): with HOLLER_HARDENING_ENABLED off, every surface the round touches is byte for byte what
// it was. The files under __snapshots__/off were written by this test against untouched main at e583f67 (before any round 50 change) and
// are committed as they came out. A change to any of them fails here.
// Covered: the city page and a weekly page (HTML and metadata, with fixture records), a record section, the storm records table, the
// Terms page, robots.txt, llms.txt, the public JSON check (/api/m/check) and the proxy's answer for a public page.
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
const hitMock = vi.fn(async (limits: unknown[]) => (limits.length >= 0 ? ('allowed' as const) : ('allowed' as const)));
vi.mock('@/lib/auth/ratelimit', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/ratelimit')>()),
  hit: (limits: unknown[]) => hitMock(limits),
}));

const OFF = { HOLLER_HARDENING_ENABLED: '', VERCEL_GIT_COMMIT_SHA: 'abcdef0123456789', CRON_SECRET: 'test-secret' };

beforeEach(() => {
  for (const [k, v] of Object.entries(OFF)) vi.stubEnv(k, v);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));
  hitMock.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const html = (node: unknown) => renderToStaticMarkup(createElement('div', null, node as never)).replace(/></g, '>\n<');

describe('r50 off: public pages are unchanged', () => {
  it('the city page', async () => {
    const mod = await import('../../app/local/[state]/[city]/page');
    const params = Promise.resolve({ state: 'georgia', city: 'atlanta-ga' });
    const meta = await mod.generateMetadata({ params });
    await expect(`${JSON.stringify(meta, null, 1)}\n${html(await mod.default({ params }))}\n`).toMatchFileSnapshot('./__snapshots__/off/city.txt');
  });

  it('a weekly page', async () => {
    const mod = await import('../../app/local/[state]/[city]/week/[week]/page');
    const params = Promise.resolve({ state: 'georgia', city: 'atlanta-ga', week: '2026-11-23' });
    const meta = await mod.generateMetadata({ params });
    await expect(`${JSON.stringify(meta, null, 1)}\n${html(await mod.default({ params }))}\n`).toMatchFileSnapshot('./__snapshots__/off/week.txt');
  });

  it('a record section with 25 rows', async () => {
    const { SectionCard } = await import('../../app/local/_components/records');
    const node = createElement(SectionCard, { def: { id: 'permits', title: 'Building permits', blurb: 'Permits.' }, items: items('permits', 25, 3000), total: 90, asOf: AS_OF });
    await expect(`${html(node)}\n`).toMatchFileSnapshot('./__snapshots__/off/section.txt');
  });

  it('the storm records table', async () => {
    const { RecordsTable } = await import('../../app/storms/_components/records-table');
    const records = Array.from({ length: 3 }, (_, i) => ({ type: 'hail' as const, at: `2026-11-20T2${i}:00:00.000Z`, timeLabel: `${i + 3}:00 PM EST`, place: `2 N Smyrna`, detail: '1.00 in', url: 'https://www.spc.noaa.gov/climo/reports/', source: 'spc' as const }));
    await expect(`${html(createElement(RecordsTable, { records, dateLabel: 'November 20, 2026' }))}\n`).toMatchFileSnapshot('./__snapshots__/off/storm-table.txt');
  });

  it('the Terms page', async () => {
    const mod = await import('../../app/terms/page');
    await expect(`${JSON.stringify(mod.metadata, null, 1)}\n${html(mod.default())}\n`).toMatchFileSnapshot('./__snapshots__/off/terms.txt');
  });
});

describe('r50 off: crawler files and the public JSON are unchanged', () => {
  it('robots.txt', async () => {
    const mod = await import('../../app/robots');
    await expect(`${JSON.stringify(mod.default(), null, 1)}\n`).toMatchFileSnapshot('./__snapshots__/off/robots.txt');
  });

  it('llms.txt', async () => {
    const mod = await import('../../app/llms.txt/route');
    const res = mod.GET();
    await expect(`${res.status} ${JSON.stringify([...res.headers.entries()])}\n${await res.text()}`).toMatchFileSnapshot('./__snapshots__/off/llms.txt');
  });

  it('/api/m/check for a covered ZIP: body, headers and the limiter keys', async () => {
    const mod = await import('../../app/api/m/check/route');
    const req = new Request('https://localholler.com/api/m/check?zip=30303&trade=roofing', { headers: { 'x-forwarded-for': '2001:db8:1:2:3:4:5:6' } });
    const res = await mod.GET(req);
    const keys = hitMock.mock.calls.map((c) => JSON.stringify(c[0]));
    await expect(`${res.status} ${JSON.stringify([...res.headers.entries()])}\n${await res.text()}\n${keys.join('\n')}\n`).toMatchFileSnapshot('./__snapshots__/off/api-check.txt');
  });

  it('the proxy answer for public pages (city, week, trade, storms) and an unknown slug', async () => {
    const { proxy } = await import('../../proxy');
    const out: string[] = [];
    for (const p of ['/local/georgia/atlanta-ga', '/local/georgia/atlanta-ga/week/2026-11-23', '/for/roofing', '/storms', '/local/georgia/nowhere-xx']) {
      const res = await proxy(new NextRequest(`https://localholler.com${p}`, { headers: { 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '203.0.113.7' } }));
      out.push(`${p} ${res.status} ${JSON.stringify([...res.headers.entries()].sort())}`);
    }
    expect(hitMock).not.toHaveBeenCalled();
    await expect(`${out.join('\n')}\n`).toMatchFileSnapshot('./__snapshots__/off/proxy.txt');
  });
});
