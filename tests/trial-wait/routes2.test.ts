/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import { DAY, iso, newWorld, type FakeWorld } from './fake-db';
import { runLifecycle, type RunDeps } from '@/lib/lifecycle/run';
import type { FullProfile, LifecycleStore } from '@/lib/lifecycle/store';
import { placeholderEnd } from '@/lib/trial-wait/read';

const h = vi.hoisted(() => ({ world: null as any, member: null as any, createCalls: 0 }));
vi.mock('@/lib/env', () => ({
  env: new Proxy({}, { get: (_t, k) => (k === 'CRON_SECRET' ? 'cron-secret-not-real' : undefined) }),
  siteUrl: 'https://localholler.com',
}));
vi.mock('@/lib/supabase/admin', async () => {
  const { adminOf: a } = await import('./fake-db');
  return {
    createAdminClient: () => {
      h.createCalls++;
      return a(h.world);
    },
  };
});
vi.mock('@/lib/mobile/auth', () => ({ requireMember: async () => ({ ok: true, ctx: h.member }) }));
vi.mock('@/lib/auth/trial', () => ({ repairShortTrial: async () => null }));

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
let w: FakeWorld;
beforeEach(() => {
  w = newWorld();
  h.world = w;
  h.createCalls = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /api/admin/check-log', () => {
  const get = async (headers: Record<string, string> = { authorization: 'Bearer cron-secret-not-real' }, qs = '') =>
    (await import('@/app/api/admin/check-log/route')).GET(new Request(`https://x.test/api/admin/check-log${qs}`, { headers }));
  it('needs the bearer secret; ?key= is refused', async () => {
    expect((await get({})).status).toBe(401);
    expect((await get({ authorization: 'Bearer nope' })).status).toBe(401);
    expect((await get({}, '?key=cron-secret-not-real')).status).toBe(401);
  });
  it('switch off: { enabled: false } and the database is not touched', async () => {
    const res = await get();
    expect(await res.json()).toEqual({ enabled: false });
    expect(h.createCalls).toBe(0);
  });
  it('switch on: the last 7 and 30 days by verdict and the top not-live pairs', async () => {
    vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1');
    const at = (d: number) => new Date(Date.now() - d * DAY).toISOString();
    w.tables.holler_check_log = [
      { id: 1, created_at: at(1), trade: 'roofing', zip: '30303', verdict: 'storm', cell: 'atlanta', signup_started_at: null },
      { id: 2, created_at: at(10), trade: 'roofing', zip: '30303', verdict: 'storm', cell: 'atlanta', signup_started_at: at(10) },
      { id: 3, created_at: at(2), trade: 'painting', zip: '60601', verdict: 'live', cell: 'chicago', signup_started_at: null },
    ];
    const res = await get();
    const body: any = await res.json();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body).toMatchObject({ enabled: true, readable: true, last7: { total: 2 }, last30: { total: 3, signupStarted: 1 } });
    expect(body.topNotLive).toEqual([expect.objectContaining({ trade: 'roofing', zip: '30303', asked: 2, verdict: 'storm' })]);
  });
});

describe('GET /api/m/me', () => {
  const created = iso(NOW - 40 * DAY);
  const profile = (over: Record<string, unknown> = {}) => ({
    user_id: 'u1', business_name: 'Ace Roofing', categories: ['roofing'], zip: '30303', city: 'Atlanta', state: 'GA', lat: 33.75, lon: -84.39, radius_mi: 25, alert_email: true,
    subscription_status: 'trialing', trial_ends_at: placeholderEnd(created), plan: 'starter', extra_areas: [], keywords: [], stripe_customer_id: null, stripe_subscription_id: null,
    email_verified_at: created, created_at: created, plan_source: 'none', store_product_id: null, store_expires_at: null, store_env: null, push_alerts: true, ...over,
  });
  const me = async () => (await import('@/app/api/m/me/route')).GET(new Request('https://x.test/api/m/me', { headers: { authorization: 'Bearer t' } }));
  beforeEach(() => {
    h.member = { user: { id: 'u1', email: 'u1@example.test', app_metadata: {} }, profile: profile() };
    w.tables.holler_trial_waiting = [{ user_id: 'u1', started_at: null }];
  });
  it('switch off: the body is meBody and the waiting table is not read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const body: any = await (await me()).json();
    vi.useRealTimers();
    expect(h.createCalls).toBe(0); // the repair is mocked here, so the route itself never built an admin client: no waiting read
    expect(body.access.trialWaiting).toBeUndefined();
  });
  it('switch on and waiting: the full trial days, never the placeholder end, trialWaiting true', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const body: any = await (await me()).json();
    vi.useRealTimers();
    expect(body.access).toMatchObject({ trialWaiting: true, trialDaysLeft: 30, state: 'trial' });
    expect(Date.parse(body.access.trialEndsAt)).toBe(NOW + 30 * DAY);
    expect(JSON.stringify(body)).not.toContain(placeholderEnd(created));
  });
  it('switch on, not waiting: untouched', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    w.tables.holler_trial_waiting = [];
    h.member.profile = profile({ trial_ends_at: iso(Date.now() + 5 * DAY) });
    const body: any = await (await me()).json();
    expect(body.access.trialWaiting).toBeUndefined();
    expect(body.access.trialDaysLeft).toBeLessThanOrEqual(5);
  });
});

describe('runLifecycle with waitingIds', () => {
  const T = new Date('2026-11-19T12:00:00.000Z');
  const H = 3_600_000;
  const prof = (id: string): FullProfile => ({
    user_id: id, business_name: `Biz ${id}`, created_at: new Date(T.getTime() - 30 * H).toISOString(), email_verified_at: new Date(T.getTime() - 29 * H).toISOString(),
    subscription_status: 'trialing', trial_ends_at: new Date(T.getTime() + 6 * 24 * H).toISOString(), stripe_subscription_id: null, categories: ['roofing'], lat: 33.7, lon: -84.4, state: 'GA', radius_mi: 25,
  } as FullProfile);
  function store(profiles: FullProfile[], ledger: Set<string>): LifecycleStore {
    return {
      loadProfiles: async () => profiles,
      loadSends: async (ids: string[]) => [...ledger].map((k) => ({ user_id: k.split(':')[0], kind: k.split(':')[1] })).filter((r) => ids.includes(r.user_id)),
      claim: async (u: string, k: string) => (ledger.has(`${u}:${k}`) ? 'exists' : (ledger.add(`${u}:${k}`), 'claimed')),
      release: async (u: string, k: string) => void ledger.delete(`${u}:${k}`),
      isOptedOut: async () => false,
      emailOf: async (u: string) => `${u}@example.test`,
      matchesOf: async () => ({ items: [], total: 0, capped: false }),
      quietPreview: async () => ({ lines: [{ label: 'building permits', count: 4 }], total: 4, capped: false, days: 90 }),
      missedSince: async () => ({ count: 0, capped: false }),
    } as unknown as LifecycleStore;
  }
  const sentTo = async (extra: Partial<RunDeps>) => {
    const sent: string[] = [];
    const ledger = new Set<string>();
    await runLifecycle({ store: store([prof('a'), prof('b')], ledger), send: async (i) => (sent.push(i.to), { ok: true as const, id: 'x' }), siteUrl: 'https://localholler.com', secret: 's', now: T, ...extra });
    return { sent, ledger };
  };
  it('no waitingIds (switch off): every member is considered, as before', async () => {
    expect((await sentTo({})).sent.sort()).toEqual(['a@example.test', 'b@example.test']);
  });
  it('a waiting member gets none of the three trial emails and no ledger row; the others are unchanged', async () => {
    const r = await sentTo({ waitingIds: async () => new Set(['a']) });
    expect(r.sent).toEqual(['b@example.test']);
    expect([...r.ledger]).toEqual(['b:welcome']);
  });
  it('a failing waiting read stops the run before anything is claimed or sent', async () => {
    const sent: string[] = [];
    const ledger = new Set<string>();
    await expect(runLifecycle({ store: store([prof('a')], ledger), send: async (i) => (sent.push(i.to), { ok: true as const, id: 'x' }), siteUrl: 'x', secret: 's', now: T, waitingIds: async () => { throw new Error('down'); } })).rejects.toThrow();
    expect(sent).toEqual([]);
    expect(ledger.size).toBe(0);
  });
});
