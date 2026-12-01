/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: the cron route, the owner route, /api/m/me and the lifecycle run, with both switches off (what they were) and on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({
  secret: 'cron-secret-not-real',
  order: [] as string[],
  lifeArgs: null as any,
  waitArgs: null as any,
  waitThrows: false,
  pruned: 0,
}));
vi.mock('@/lib/env', () => ({
  env: new Proxy({}, { get: (_t, k) => (k === 'CRON_SECRET' ? h.secret : undefined) }),
  siteUrl: 'https://localholler.com',
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: () => ({}) }) }));
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/lifecycle', () => ({
  createStore: (db: unknown) => ({ db }),
  runLifecycle: async (a: unknown) => {
    h.order.push('lifecycle');
    h.lifeArgs = a;
    return { ok: true, sent: { welcome: 0, trial_ending: 0, trial_ended: 0 } };
  },
}));
vi.mock('@/lib/trial-wait/run', () => ({
  WAIT_BUDGET_MS: 15_000,
  runWaitingTrials: async (a: unknown) => {
    h.order.push('waiting');
    h.waitArgs = a;
    if (h.waitThrows) throw new Error('db down');
    return { ok: true, considered: 0, started: 0 };
  },
}));
vi.mock('@/lib/trial-wait/ids', () => ({ waitingUserIds: async () => new Set<string>() }));
vi.mock('@/lib/trial-wait/counts', () => ({ loadWaitCounts: async () => null }));
vi.mock('@/lib/analytics/server', () => ({ track: async () => undefined }));
vi.mock('@/lib/check/log', () => ({ pruneCheckLog: async () => ((h.pruned += 1), true) }));
vi.mock('@/lib/auth/trial', () => ({ repairTrialForCron: async () => null }));
vi.mock('@/lib/auth/member-lang', () => ({ loadMemberLangs: async () => new Map() }));
vi.mock('@/lib/ai', () => ({ rankSignals: () => [], scoresFor: async () => new Map() }));

const auth = { authorization: 'Bearer cron-secret-not-real' };
const req = (qs = '') => new Request(`https://x.test/api/cron/lifecycle${qs}`, { headers: auth });

beforeEach(() => {
  h.order = [];
  h.lifeArgs = null;
  h.waitArgs = null;
  h.waitThrows = false;
  h.pruned = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('GET /api/cron/lifecycle', () => {
  it('both switches off: only the lifecycle run, no waitingIds, no budget override, and the answer has no new keys', async () => {
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    const body: any = await (await GET(req())).json();
    expect(h.order).toEqual(['lifecycle']);
    expect('waitingIds' in h.lifeArgs).toBe(false);
    expect('budgetMs' in h.lifeArgs).toBe(false);
    expect(Object.keys(body).sort()).toEqual(['ms', 'ok', 'sent']);
    expect(h.pruned).toBe(0);
  });
  it('trial waits on: the waiting pass runs FIRST with its own budget, the lifecycle run gets waitingIds and the rest of its time, the answer has trialWaits', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    const body: any = await (await GET(req())).json();
    expect(h.order).toEqual(['waiting', 'lifecycle']);
    expect(h.waitArgs.budgetMs).toBe(15_000);
    expect(h.waitArgs.dry).toBe(false);
    expect(typeof h.lifeArgs.waitingIds).toBe('function');
    expect(h.lifeArgs.budgetMs).toBeGreaterThan(10_000);
    expect(h.lifeArgs.budgetMs).toBeLessThanOrEqual(50_000);
    expect(body.trialWaits).toMatchObject({ ok: true });
  });
  it('?dry=1 reaches the waiting pass', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    await GET(req('?dry=1'));
    expect(h.waitArgs.dry).toBe(true);
  });
  it('a failing waiting pass never stops the lifecycle emails; it is reported as run_failed with no detail', async () => {
    vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
    h.waitThrows = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    const res = await GET(req());
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(h.order).toEqual(['waiting', 'lifecycle']);
    expect(body.trialWaits).toEqual({ ok: false, error: 'run_failed' });
    expect(JSON.stringify(body)).not.toContain('db down');
  });
  it('check log on: pruned once a day, in the 04:xx UTC run only, never in a dry run', async () => {
    vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1');
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T03:17:00Z'));
    expect(Object.keys((await (await GET(req())).json()) as object)).not.toContain('checkLogPruned');
    vi.setSystemTime(new Date('2026-12-02T04:17:00Z'));
    expect(((await (await GET(req())).json()) as any).checkLogPruned).toBe(true);
    expect(((await (await GET(req('?dry=1'))).json()) as any).checkLogPruned).toBeUndefined();
    expect(h.pruned).toBe(1);
  });
});
