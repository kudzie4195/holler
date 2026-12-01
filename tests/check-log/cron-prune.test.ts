/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: the 180 day prune runs in the 04:xx UTC lifecycle run whatever HOLLER_CHECK_LOG_ENABLED says; otherwise the answer is what it was.
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ pruned: 0 }));
vi.mock('@/lib/env', () => ({ env: new Proxy({}, { get: (_t, k) => (k === 'CRON_SECRET' ? 'cron-secret-not-real' : undefined) }), siteUrl: 'https://localholler.com' }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: () => ({ delete: () => ({ lt: async () => (h.pruned++, { error: null }) }) }) }) }));
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/lifecycle', () => ({ createStore: () => ({}), runLifecycle: async () => ({ ok: true, sent: { welcome: 0, trial_ending: 0, trial_ended: 0 } }) }));
vi.mock('@/lib/auth/trial', () => ({ repairTrialForCron: async () => null }));
vi.mock('@/lib/auth/member-lang', () => ({ loadMemberLangs: async () => new Map() }));
vi.mock('@/lib/ai', () => ({ rankSignals: () => [], scoresFor: async () => new Map() }));

const req = (qs = '') => new Request(`https://x.test/api/cron/lifecycle${qs}`, { headers: { authorization: 'Bearer cron-secret-not-real' } });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); h.pruned = 0; });

describe('lifecycle cron and the check log prune', () => {
  it('switch off, 04:xx UTC: prunes; any other hour or a dry run: does not, and the answer has no new key', async () => {
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T03:17:00Z'));
    expect(Object.keys((await (await GET(req())).json()) as object).sort()).toEqual(['ms', 'ok', 'sent']);
    vi.setSystemTime(new Date('2026-12-02T04:17:00Z'));
    expect(((await (await GET(req())).json()) as any).checkLogPruned).toBe(true);
    expect(h.pruned).toBe(1);
    expect(((await (await GET(req('?dry=1'))).json()) as any).checkLogPruned).toBeUndefined();
    expect(h.pruned).toBe(1);
  });
  it('a missing table (0043 not run) does not break the cron', async () => {
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: () => ({ delete: () => ({ lt: async () => ({ error: { code: '42P01' } }) }) }) }) }));
    vi.resetModules();
    const { GET } = await import('@/app/api/cron/lifecycle/route');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T04:17:00Z'));
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).checkLogPruned).toBe(false);
  });
});
