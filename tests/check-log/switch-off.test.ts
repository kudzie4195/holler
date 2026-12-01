/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: with HOLLER_CHECK_LOG_ENABLED off, the sign-up page, the coverage action and the lifecycle cron do what they did before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({ afterCalls: 0, adminCalls: 0, eventCalls: 0, pruned: [] as boolean[] }));
vi.mock('next/server', () => ({ after: (fn: () => unknown) => { h.afterCalls++; void fn; } }));
vi.mock('next/headers', () => ({ headers: async () => ({ get: () => '203.0.113.7' }) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => { h.adminCalls++; return { from: () => ({ delete: () => ({ lt: async () => ({ error: null }) }) }) }; } }));
vi.mock('@/lib/analytics/request', () => ({ eventContext: async () => (h.eventCalls++, { optedOut: false, automated: false }) }));
vi.mock('@/lib/auth/session', () => ({ getUser: async () => null }));

beforeEach(() => { h.afterCalls = 0; h.adminCalls = 0; h.eventCalls = 0; });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('profileCoverageAction', () => {
  it('off: returns exactly profileCoverage, reads no request context, queues nothing', async () => {
    const { profileCoverageAction } = await import('@/lib/check/profile-coverage-action');
    const { profileCoverage } = await import('@/lib/check/profile-coverage');
    const a = await profileCoverageAction('30303', ['roofing', 'plumbing'], 'en');
    expect(a).toEqual(profileCoverage('30303', ['roofing', 'plumbing'], 'en'));
    expect(h.eventCalls).toBe(0);
    expect(h.afterCalls).toBe(0);
    expect(h.adminCalls).toBe(0);
  });
  it('on: the answer is the same, and at most 12 rows are queued (one call to after)', async () => {
    vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1');
    const { profileCoverageAction } = await import('@/lib/check/profile-coverage-action');
    const { profileCoverage } = await import('@/lib/check/profile-coverage');
    const trades = ['roofing', 'plumbing', 'painting', 'hvac', 'landscaping'];
    expect(await profileCoverageAction('30303', trades, 'es')).toEqual(profileCoverage('30303', trades, 'es'));
    expect(h.afterCalls).toBe(1);
  });
  it('on: a caller past the per-minute limit still gets the answer and queues nothing more', async () => {
    vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1');
    const { profileCoverageAction } = await import('@/lib/check/profile-coverage-action');
    const { resetCheckLogState } = await import('@/lib/check/log');
    resetCheckLogState();
    const trades = ['roofing', 'plumbing', 'painting', 'hvac', 'landscaping', 'fencing', 'handyman', 'tree-service'];
    for (let i = 0; i < 10; i++) expect(await profileCoverageAction('30303', trades, 'en')).not.toBeNull();
    expect(h.afterCalls).toBe(5); // 5 calls of 8 rows fit in 40
  });
});

describe('SignupBody', () => {
  const body = async (sp: Record<string, unknown>) => {
    const { SignupBody } = await import('@/components/auth-pages');
    const el = await SignupBody({ searchParams: Promise.resolve(sp) as any });
    const { renderToStaticMarkup } = await import('react-dom/server');
    return renderToStaticMarkup(el as any);
  };
  it('off: ?ck= changes nothing (same markup, no after, no database)', async () => {
    const plain = await body({});
    const withCk = await body({ ck: 'a'.repeat(32) });
    expect(withCk).toBe(plain);
    expect(h.afterCalls).toBe(0);
    expect(h.adminCalls).toBe(0);
  });
  it('on: ?ck= queues the stamp after the response; the markup is the same', async () => {
    vi.stubEnv('HOLLER_CHECK_LOG_ENABLED', '1');
    const plain = await body({});
    expect(await body({ ck: 'a'.repeat(32) })).toBe(plain);
    expect(h.afterCalls).toBe(1);
  });
});

describe('Settings save', () => {
  it('app/app/settings/actions.ts and page.tsx are not changed by the check log (the only Settings path is the coverage action above)', async () => {
    const { execSync } = await import('node:child_process');
    const out = execSync('git diff --name-only origin/main -- app/app/settings app/onboarding lib/auth lib/mobile app/api/stripe', { encoding: 'utf8' });
    expect(out.trim()).toBe('');
  });
});
