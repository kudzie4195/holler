// Round 43 (review item 6): lib/coverage/load.ts. A failed state read never throws: the page gets every switched-on feed, says so, and
// the failure is cached for a minute only; a good read is cached about an hour and drops feeds with no recent record. Database mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({
  life: [] as unknown[],
  adminThrows: false,
  statesThrow: false,
  results: [] as { id: string; state: string; lastRecordAt: string | null }[],
}));
vi.mock('next/cache', () => ({ cacheLife: (v: unknown) => h.life.push(v) }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (h.adminThrows) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
    return {};
  },
}));
vi.mock('@/lib/signals/source-state-load', () => ({
  loadSourceStates: async () => {
    if (h.statesThrow) throw new Error('source_health read failed');
    return h.results;
  },
}));

import { loadCoverageStates, loadCoverageView } from '@/lib/coverage/load';
import { coverageInputs } from '@/lib/coverage/view';

beforeEach(() => {
  h.life = [];
  h.adminThrows = false;
  h.statesThrow = false;
  h.results = [];
});

describe('loadCoverageView', () => {
  it('no admin client: the switched-on list with statusKnown false, cached for a minute', async () => {
    h.adminThrows = true;
    const v = await loadCoverageView('en');
    expect(v.statusKnown).toBe(false);
    expect(v.totals.feeds).toBe(coverageInputs(null, Date.now()).feeds.length);
    expect(v.places.some((p) => p.type === 'live')).toBe(true);
    expect(h.life).toEqual([{ stale: 60, revalidate: 60, expire: 300 }]);
  });
  it('a failed state read: the same fail-soft answer, in Spanish too', async () => {
    h.statesThrow = true;
    expect(await loadCoverageStates(new Date())).toBeNull();
    const v = await loadCoverageView('es');
    expect(v.statusKnown).toBe(false);
    expect(v.lang).toBe('es');
    expect(h.life.at(-1)).toEqual({ stale: 60, revalidate: 60, expire: 300 });
  });
  it('a good read: cached about an hour; only feeds with a record in the last 30 days are live', async () => {
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const old = new Date(Date.now() - 45 * 86_400_000).toISOString();
    h.results = [
      { id: 'socrata-chicago-permits', state: 'healthy', lastRecordAt: recent },
      { id: 'socrata-chicago-311', state: 'healthy', lastRecordAt: old },
      { id: 'socrata-seattle-permits', state: 'healthy', lastRecordAt: null },
    ];
    const v = await loadCoverageView('en');
    expect(v.statusKnown).toBe(true);
    expect(h.life).toEqual([{ stale: 300, revalidate: 3600, expire: 7200 }]);
    expect(v.places.filter((p) => p.type === 'live').map((p) => p.key)).toEqual(['metro-chicago']);
    expect(v.totals.feeds).toBe(1);
    expect(Date.parse(v.asOf)).toBeGreaterThan(Date.now() - 60_000);
  });
});
