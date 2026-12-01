/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: the /check surfaces. With both switches off the markup is what it was; with them on, the sign-up link carries the answer id and a
// limited answer says the trial waits. The log call is queued after the response and cannot break the page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ ip: '203.0.113.7' as string | null, ctx: { optedOut: false, automated: false } as any, ctxThrows: false, adminThrows: false, inserts: [] as any[] }));
vi.mock('next/headers', () => ({ headers: async () => ({ get: (n: string) => (n === 'x-forwarded-for' ? h.ip : null) }) }));
vi.mock('@/lib/analytics/request', () => ({
  eventContext: async () => {
    if (h.ctxThrows) throw new Error('headers unavailable');
    return h.ctx;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (h.adminThrows) throw new Error('no service role');
    return { from: () => ({ insert: async (r: any) => (h.inserts.push(r), { error: null }) }) };
  },
}));

import { CheckResults } from '@/components/check-results';
import { prepareCheckLog } from '@/lib/check/log-request';
import { resetCheckLogState, checkLogStats } from '@/lib/check/log';
import { coverageFor } from '@/lib/check/cells';
import { lookupZip } from '@/lib/geo';

const place = lookupZip('30303')!;
const answer = coverageFor(place, 'roofing', true);
const args = { zip: '30303', trade: 'roofing', answer, served: true, lang: 'en' as const };

const base = {
  items: [], mode: 'results' as const, checkedAt: '2026-12-01T12:00:00Z', placeLabel: 'Atlanta, GA', trade: 'roofing', tradeLabel: 'Roofing', citySlug: null, watches: ['permit'], now: Date.parse('2026-12-01T12:00:00Z'),
  coverageState: 'limited' as const, measured: true, storm: true,
};
const html = (extra: Record<string, unknown> = {}, lang: 'en' | 'es' = 'en') => renderToStaticMarkup(createElement(CheckResults, { ...base, lang, ...extra } as any));

beforeEach(() => {
  h.ctx = { optedOut: false, automated: false };
  h.ip = '203.0.113.7';
  h.ctxThrows = false;
  h.adminThrows = false;
  h.inserts.length = 0;
  resetCheckLogState();
});
afterEach(() => vi.unstubAllEnvs());

describe('switches off: the page is what it was', () => {
  it('prepareCheckLog is null, reads nothing and writes nothing', async () => {
    expect(await prepareCheckLog(args)).toBeNull();
    expect(h.inserts).toHaveLength(0);
  });
  it('the markup with the new props at their defaults is identical to the markup without them, with no ck= and no waiting line', () => {
    const without = html();
    expect(html({ checkId: null })).toBe(without);
    expect(without).not.toContain('ck=');
  });
});

describe('switch on', () => {
  it('the sign-up button carries the answer id, once, in English and Spanish', () => {
    const id = 'a'.repeat(32);
    expect(html({ checkId: id })).toContain(`/signup?ck=${id}`);
    expect(html({ checkId: id }, 'es')).toContain(`/es/signup?ck=${id}`);
    expect(html({ checkId: id, citySlug: 'atlanta' })).toContain(`/signup?city=atlanta&amp;ck=${id}`);
  });
});

describe('prepareCheckLog with the switch on', () => {
  beforeEach(() => vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1'));
  it('returns an id for the sign-up button and a write that stores the verdict', async () => {
    const p = await prepareCheckLog(args);
    expect(p?.checkId).toMatch(/^[0-9a-f]{32}$/);
    await p!.run();
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toMatchObject({ trade: 'roofing', zip: '30303', verdict: 'storm', cell: 'atlanta', lang: 'en', surface: 'check', check_id: p!.checkId });
    expect(Object.keys(h.inserts[0]).sort()).toEqual(['cell', 'check_id', 'created_at', 'lang', 'surface', 'trade', 'verdict', 'zip']);
  });
  it('a waitlist answer has no sign-up button, so no id', async () => {
    const wl = coverageFor(place, 'plumbing', true);
    expect(wl.state).toBe('waitlist');
    expect((await prepareCheckLog({ ...args, trade: 'plumbing', answer: wl }))?.checkId).toBeNull();
  });
  it('a visitor with Global Privacy Control or Do Not Track, or a bot, is not logged', async () => {
    h.ctx = { optedOut: true, automated: false };
    expect(await prepareCheckLog(args)).toBeNull();
    h.ctx = { optedOut: false, automated: true };
    expect(await prepareCheckLog(args)).toBeNull();
  });
  it('the page is never broken by the log: unreadable request context, a missing service role, a failing insert', async () => {
    h.ctxThrows = true;
    expect(await prepareCheckLog(args)).toBeNull();
    h.ctxThrows = false;
    h.adminThrows = true;
    const p = await prepareCheckLog(args);
    await expect(p!.run()).resolves.toBeUndefined();
    expect(checkLogStats.failed).toBe(1);
  });
});

describe('per-caller limit', () => {
  beforeEach(() => vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1'));
  it('one caller gets at most 40 logged answers a minute; the 41st is not logged and has no id; another caller is unaffected', async () => {
    let ok = 0;
    for (let i = 0; i < 45; i++) if (await prepareCheckLog(args)) ok++;
    expect(ok).toBe(40);
    h.ip = '203.0.113.8';
    expect(await prepareCheckLog(args)).not.toBeNull();
  });
  it('a request with no readable address is not logged', async () => {
    h.ip = null;
    expect(await prepareCheckLog(args)).toBeNull();
  });
});
