// Round 38: completeOnboarding with HOLLER_TRIAL_WAITS_ENABLED. Off: the original calls in the original order. On and waiting: no trial rules, no
// stamp, a signup without trial_start. On and live (or a returning member): the original path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const USER = '0b1f4a3e-8d1c-4d0e-9a55-2f6c1d2e3a4b';
const s = vi.hoisted(() => ({ stamp: null as string | null, enter: 'waiting' as 'waiting' | 'not' | 'throw', order: [] as string[], recorded: [] as { id: string; opts?: unknown }[] }));

vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { to }); } }));
vi.mock('@/lib/auth/session', () => ({ getUser: async () => ({ id: USER, email: 'a@x.test' }) }));
vi.mock('@/lib/auth/profile', () => ({ saveProfile: async () => ({ ok: true }) }));
vi.mock('@/lib/signals/backfill-run', () => ({ backfillWithLimit: async () => void s.order.push('backfill') }));
vi.mock('@/lib/auth/verification', () => ({ applyPendingVerification: async () => void s.order.push('verify') }));
vi.mock('@/lib/auth/trial', () => ({ applyTrialRules: async () => (s.order.push('applyTrialRules'), 'first') }));
vi.mock('@/lib/trial-wait/state', () => ({
  enterWaiting: async () => {
    s.order.push('enterWaiting');
    if (s.enter === 'throw') throw new Error('boom');
    return s.enter;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ auth: { admin: { getUserById: async () => ({ data: { user: { id: USER, app_metadata: s.stamp ? { holler_trial_started_at: s.stamp } : {} } }, error: null }) } } }),
}));
vi.mock('@/lib/analytics/request', async () => {
  const real = await vi.importActual<typeof import('@/lib/analytics/request')>('@/lib/analytics/request');
  return { ...real, recordSignup: async (id: string, opts?: unknown) => void s.recorded.push({ id, opts }) };
});

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  s.stamp = null;
  s.enter = 'waiting';
  s.order = [];
  s.recorded = [];
});

async function run() {
  const { completeOnboarding } = await import('@/app/onboarding/actions');
  await completeOnboarding({} as never, new FormData()).catch((e: { to?: string }) => {
    if (!e.to) throw e;
  });
}

describe('completeOnboarding and the waiting trial', () => {
  it('switch off: the waiting code is never called and the original path runs', async () => {
    await run();
    expect(s.order).not.toContain('enterWaiting');
    expect(s.order).toContain('applyTrialRules');
    expect(s.recorded).toEqual([{ id: USER, opts: undefined }]);
  });
  it('switch on, area not live: waiting. No trial rules, signup recorded without trial_start, the rest of the sign-up runs', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    await run();
    expect(s.order).toEqual(['enterWaiting', 'backfill', 'verify']);
    expect(s.recorded).toEqual([{ id: USER, opts: { trialStart: false } }]);
  });
  it('switch on, area live: the original path (trial rules, signup with trial_start)', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    s.enter = 'not';
    await run();
    expect(s.order).toContain('applyTrialRules');
    expect(s.recorded).toEqual([{ id: USER, opts: undefined }]);
  });
  it('switch on, returning member (a stamp exists): never waits, the original path', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    s.stamp = '2026-09-01T00:00:00.000Z';
    await run();
    expect(s.order).not.toContain('enterWaiting');
    expect(s.order).toContain('applyTrialRules');
  });
  it('switch on, the waiting check throws: the member gets the normal trial, the sign-up is not broken', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    s.enter = 'throw';
    await run();
    expect(s.order).toContain('applyTrialRules');
  });
});
