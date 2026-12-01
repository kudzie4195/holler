/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: nothing charges early and nothing locks a waiting member out; with the switch off every path is what it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import { DAY, adminOf, iso, newWorld, type FakeWorld } from './fake-db';
import { applyTrialRulesDetailed, repairShortTrialChecked } from '@/lib/auth/trial';
import { placeholderEnd } from '@/lib/trial-wait/read';
import { deleteHollerAccount } from '@/lib/mobile/account';
import { TRIAL_DAYS } from '@/lib/auth/membership';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
let w: FakeWorld;

/** A member who signed up 40 days ago for an area that was not live, and still waits. */
function waitingMember(over: Record<string, unknown> = {}) {
  const created = iso(NOW - 40 * DAY);
  w = newWorld();
  w.tables.holler_profiles = [{ user_id: 'u1', business_name: 'Ace', subscription_status: 'trialing', stripe_customer_id: null, stripe_subscription_id: null, plan: 'starter', plan_source: 'none', created_at: created, trial_ends_at: placeholderEnd(created), ...over }];
  w.tables.holler_trial_waiting = [{ user_id: 'u1', zip: '30303', trade: 'roofing', cell: 'atlanta', verdict: 'storm', signed_up_at: created, waiting_since: created, welcome_sent_at: null, started_at: null, live_sent_at: null }];
  w.users.u1 = { email: 'u1@example.test', app_metadata: {} };
}

beforeEach(() => {
  vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the trial rules leave a waiting member alone', () => {
  it('no stamp, no cap cut, no extension, no write at all', async () => {
    waitingMember();
    const r = await applyTrialRulesDetailed(adminOf(w), 'u1', new Date(NOW));
    expect(r).toEqual({ outcome: 'unchanged', extended: false, storedEnd: null });
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBeUndefined();
    expect(w.writes.holler_profiles ?? 0).toBe(0);
    expect(w.writes.auth ?? 0).toBe(0);
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(placeholderEnd(w.tables.holler_profiles[0].created_at));
  });
  it('the 72 hour REVIVE rule does not misfire: a waiting row whose end was lost is not "revived" into a trial that has nearly run out', async () => {
    waitingMember({ trial_ends_at: iso(NOW - 10 * DAY) }); // looks like an ended trial
    expect((await applyTrialRulesDetailed(adminOf(w), 'u1', new Date(NOW))).outcome).toBe('unchanged');
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(iso(NOW - 10 * DAY));
    const r = await repairShortTrialChecked({ id: 'u1', app_metadata: {} }, w.tables.holler_profiles[0] as any, () => adminOf(w), new Date(NOW));
    expect(r).toEqual({ end: null, failed: false });
    expect(w.writes.holler_profiles ?? 0).toBe(0);
  });
  it('an unreadable waiting state is an error (callers that charge stop), not a guess', async () => {
    waitingMember();
    w.fail.push({ table: 'holler_trial_waiting', op: 'select', code: 'XX000' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await applyTrialRulesDetailed(adminOf(w), 'u1', new Date(NOW))).outcome).toBe('error');
  });
  it('a member who is not waiting gets the rules exactly as before (stamp written, nothing else changes)', async () => {
    waitingMember({ created_at: iso(NOW - 2 * DAY), trial_ends_at: iso(NOW + 28 * DAY) });
    w.tables.holler_trial_waiting = [];
    const r = await applyTrialRulesDetailed(adminOf(w), 'u1', new Date(NOW));
    expect(r.outcome).toBe('first');
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBe(iso(NOW - 2 * DAY));
  });
  it('switch off: the waiting table is never read, and the rules behave as before even for a row that has a waiting record', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '');
    waitingMember();
    const reads: string[] = [];
    const real = adminOf(w);
    const spy = { ...real, from: (t: string) => (reads.push(t), real.from(t)) };
    const r = await applyTrialRulesDetailed(spy, 'u1', new Date(NOW));
    expect(reads).not.toContain('holler_trial_waiting');
    expect(r.outcome).toBe('first'); // the legacy path: stamp written, then the end beyond the cap is cut
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBeDefined();
  });
});

describe('POST /api/stripe/checkout', () => {
  const sessions: any[] = [];
  let stripeCalls: string[];
  async function checkout() {
    vi.resetModules();
    sessions.length = 0;
    stripeCalls = [];
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://holler.test');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'a@x.com', app_metadata: { ...w.users.u1.app_metadata } } } }) } }) }));
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminOf(w) }));
    vi.doMock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed' }));
    vi.doMock('@/lib/stripe', async (orig) => {
      const actual = await orig<typeof import('../../lib/stripe')>();
      const trace = (n: string) => () => (stripeCalls.push(n), Promise.resolve({ id: 'x' }));
      return {
        ...actual,
        getStripe: () => ({
          customers: { create: trace('customers.create') },
          checkout: { sessions: { create: async (p: any) => (stripeCalls.push('sessions.create'), sessions.push(p), { url: 'https://checkout.stripe.test/s' }) } },
          subscriptions: { retrieve: trace('subscriptions.retrieve') },
          products: { retrieve: async (id: string) => (stripeCalls.push('products.retrieve'), { id, active: true, name: 'Holler Solo', metadata: { app: 'holler' } }), create: trace('products.create'), update: trace('products.update') },
        }),
      };
    });
    const { POST } = await import('../../app/api/stripe/checkout/route');
    return POST(new Request('http://x.test/api/stripe/checkout', { method: 'POST', body: '', headers: { 'content-type': 'application/json' } }));
  }
  afterEach(() => {
    for (const m of ['@/lib/supabase/server', '@/lib/supabase/admin', '@/lib/auth/ratelimit', '@/lib/stripe']) vi.doUnmock(m);
  });

  it('a waiting member: 409 trial_waiting, no Stripe call of any kind, no database write', async () => {
    waitingMember();
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'trial_waiting' });
    expect(stripeCalls).toEqual([]);
    expect(w.writes.holler_profiles ?? 0).toBe(0);
  });
  it('a lost waiting row with the placeholder end still on the profile is refused the same way (never a 60-day trial passed to Stripe)', async () => {
    waitingMember();
    w.tables.holler_trial_waiting = [];
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(stripeCalls).toEqual([]);
  });
  it('a waiting state that cannot be read fails closed (503), no Stripe call', async () => {
    waitingMember();
    w.fail.push({ table: 'holler_trial_waiting', op: 'select', code: 'XX000' });
    const res = await checkout();
    expect(res.status).toBe(503);
    expect(stripeCalls).toEqual([]);
  });
  it('once the trial has started the same member can subscribe, with a trial that ends at the real end', async () => {
    waitingMember();
    const start = NOW - 3 * DAY;
    Object.assign(w.tables.holler_profiles[0], { created_at: iso(start), trial_ends_at: iso(start + TRIAL_DAYS * DAY) });
    w.tables.holler_trial_waiting[0].started_at = iso(start);
    w.users.u1.app_metadata.holler_trial_started_at = iso(start);
    const res = await checkout();
    expect(res.status).toBe(200);
    expect(sessions[0].subscription_data.trial_end * 1000).toBe(start + TRIAL_DAYS * DAY);
  });
  it('a live-area member is untouched by the switch', async () => {
    waitingMember();
    w.tables.holler_trial_waiting = [];
    Object.assign(w.tables.holler_profiles[0], { created_at: iso(NOW - 5 * DAY), trial_ends_at: iso(NOW + 25 * DAY) });
    w.users.u1.app_metadata.holler_trial_started_at = iso(NOW - 5 * DAY);
    const res = await checkout();
    expect(res.status).toBe(200);
    expect(sessions[0].subscription_data.trial_end * 1000).toBe(NOW + 25 * DAY);
  });
  it('switch off: the waiting table is not read and the route is what it was', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '');
    waitingMember();
    w.tables.holler_trial_waiting = [];
    Object.assign(w.tables.holler_profiles[0], { created_at: iso(NOW - 5 * DAY), trial_ends_at: iso(NOW + 25 * DAY) });
    w.users.u1.app_metadata.holler_trial_started_at = iso(NOW - 5 * DAY);
    const reads: string[] = [];
    const real = adminOf(w);
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ ...real, from: (t: string) => (reads.push(t), real.from(t)) }) }));
    // checkout() re-mocks admin; call the route pieces directly instead
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'a@x.com', app_metadata: { ...w.users.u1.app_metadata } } } }) } }) }));
    vi.doMock('@/lib/auth/ratelimit', () => ({ hit: async () => 'allowed' }));
    vi.doMock('@/lib/stripe', async (orig) => {
      const actual = await orig<typeof import('../../lib/stripe')>();
      return { ...actual, getStripe: () => ({ customers: { create: async () => ({ id: 'cus_1' }) }, checkout: { sessions: { create: async () => ({ url: 'https://checkout.stripe.test/s' }) } }, subscriptions: { retrieve: async () => null }, products: { retrieve: async (id: string) => ({ id, active: true, name: 'Holler Solo', metadata: { app: 'holler' } }), create: vi.fn(), update: vi.fn() } }) };
    });
    const { POST } = await import('../../app/api/stripe/checkout/route');
    const res = await POST(new Request('http://x.test/api/stripe/checkout', { method: 'POST', body: '', headers: { 'content-type': 'application/json' } }));
    expect(res.status).toBe(200);
    expect(reads).not.toContain('holler_trial_waiting');
  });
});

describe('deleting the account of a member whose trial never started', () => {
  const stripe = null;
  it('leaves no trial stamp (they have not used their trial) and removes the waiting row', async () => {
    waitingMember();
    const a = adminOf(w);
    const res = await deleteHollerAccount({ admin: a, userId: 'u1', stripe, now: new Date(NOW) });
    expect(res.ok).toBe(true);
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBeUndefined();
    expect(w.users.u1.app_metadata.holler_left_at).toBeDefined();
    expect(w.tables.holler_trial_waiting).toHaveLength(0);
    expect(w.tables.holler_profiles).toHaveLength(0);
  });
  it('a member whose trial did start still gets the stamp, as before', async () => {
    waitingMember();
    w.tables.holler_trial_waiting[0].started_at = iso(NOW - DAY);
    Object.assign(w.tables.holler_profiles[0], { created_at: iso(NOW - DAY), trial_ends_at: iso(NOW + 29 * DAY) });
    await deleteHollerAccount({ admin: adminOf(w), userId: 'u1', stripe, now: new Date(NOW) });
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBe(iso(NOW - DAY));
  });
  it('switch off: the stamp is written from created_at as it always was, and the waiting table is not read', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '');
    waitingMember();
    const reads: string[] = [];
    const real = adminOf(w);
    const created = w.tables.holler_profiles[0].created_at;
    await deleteHollerAccount({ admin: { ...real, from: (t: string) => (reads.push(t), real.from(t)) }, userId: 'u1', stripe, now: new Date(NOW) });
    expect(reads).not.toContain('holler_trial_waiting');
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBe(created);
  });
});
