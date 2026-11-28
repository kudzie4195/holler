import { describe, expect, it } from 'vitest';
import {
  computeStatus,
  isStaleNoNew,
  nextHealthRow,
  recordSourceHealth,
  staleRuleApplies,
  staleRuleEnabled,
  summarizeSourceHealth,
  withoutStale,
  type SourceHealthRow,
} from '@/lib/signals/health';
import { evaluateSources } from '@/lib/monitor/rules';
import type { Db } from '@/lib/signals/store';

// The live holler_source_health row of arcgis-atlanta-permits read on 2026-11-28 (read-only SELECT): runs every 6 h without error, newest
// Opend 2026-11-19, last new row stored 2026-11-19 21:30, last run that parsed any row 2026-11-25 21:30 (the old rows draining out of the
// 7-day window), stored status "healthy".
const NOW = new Date('2026-11-28T15:47:00Z');
const ATL: SourceHealthRow = {
  source: 'arcgis-atlanta-permits',
  last_run_at: '2026-11-28T15:30:03.522Z',
  last_success_at: '2026-11-28T15:30:03.522Z',
  last_error: null,
  last_record_at: '2026-11-19T00:00:00.000Z',
  rows_seen_last_run: 0,
  rows_new_last_run: 0,
  consecutive_failures: 0,
  status: 'healthy',
  updated_at: '2026-11-28T15:30:03.522Z',
  last_new_at: '2026-11-19T21:30:04.551Z',
  last_rows_seen_at: '2026-11-25T21:30:01.305Z',
  tracked_since: '2026-11-19T11:22:45.371Z',
};
const input = (r: SourceHealthRow, staleRule: boolean, now = NOW) => ({
  source: r.source,
  now,
  lastSuccessAt: r.last_success_at,
  lastRecordAt: r.last_record_at,
  consecutiveFailures: r.consecutive_failures,
  lastNewAt: r.last_new_at,
  lastRowsSeenAt: r.last_rows_seen_at,
  trackedSince: r.tracked_since,
  staleRule,
});

describe('stale rule switch', () => {
  it('is on only for 1, true, on, yes', () => {
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(staleRuleEnabled(v)).toBe(true);
    for (const v of [undefined, '', '0', 'false', 'off', 'enabled']) expect(staleRuleEnabled(v)).toBe(false);
  });
  it('applies to daily city feeds, not to Cobb County, inspections, bids or federal sources', () => {
    expect(staleRuleApplies('arcgis-atlanta-permits')).toBe(true);
    expect(staleRuleApplies('socrata-oakland-311')).toBe(true);
    expect(staleRuleApplies('arcgis-cobb-residential-permits')).toBe(false);
    expect(staleRuleApplies('arcgis-cobb-commercial-permits')).toBe(false);
    expect(staleRuleApplies('arcgis-miamidade-building-violations')).toBe(false);
    expect(staleRuleApplies('bids-batonrouge')).toBe(false);
    expect(staleRuleApplies('sam-gov')).toBe(false);
  });
});

describe('Atlanta permits stall (live row 2026-11-28)', () => {
  it('switch off: healthy, exactly as stored today', () => {
    expect(computeStatus(input(ATL, false))).toBe('healthy');
  });
  it('switch on: stale', () => {
    expect(computeStatus(input(ATL, true))).toBe('stale');
  });
  it('the switch default reads the environment and is off when unset', () => {
    const { staleRule: _s, ...rest } = input(ATL, false);
    void _s;
    expect(computeStatus(rest)).toBe(process.env.HOLLER_STALE_SOURCE_RULE_ENABLED ? computeStatus(input(ATL, staleRuleEnabled())) : 'healthy');
  });
  it('once the record-age rule fires it is delayed (worse), not stale', () => {
    expect(computeStatus(input(ATL, true, new Date('2026-11-29T12:00:01Z')))).toBe('delayed');
    expect(computeStatus(input(ATL, false, new Date('2026-11-29T12:00:01Z')))).toBe('delayed');
  });
  it('unavailable and degraded still win', () => {
    expect(computeStatus({ ...input(ATL, true), consecutiveFailures: 3 })).toBe('unavailable');
  });
});

describe('isStaleNoNew limits', () => {
  const base = input(ATL, true);
  const at = (iso: string) => ({ ...base, now: new Date(iso) });
  it('exactly 5 days after the last new row is not past the limit', () => {
    expect(isStaleNoNew(at('2026-11-24T21:30:04.551Z'))).toBe(false);
    expect(isStaleNoNew(at('2026-11-24T21:30:04.552Z'))).toBe(true);
  });
  it('a source tracked for 5 days or less is not judged', () => {
    expect(isStaleNoNew({ ...base, trackedSince: '2026-11-24T00:00:00Z' })).toBe(false);
    expect(isStaleNoNew({ ...base, trackedSince: null })).toBe(false);
  });
  it('a source that never parsed a row is left to the record-age rules', () => {
    expect(isStaleNoNew({ ...base, lastRowsSeenAt: null })).toBe(false);
  });
  it('a recent new row clears it', () => {
    expect(isStaleNoNew({ ...base, lastNewAt: '2026-11-27T09:30:00Z' })).toBe(false);
  });
  it('before migration 0018 filled last_new_at, the newest record date is used', () => {
    expect(isStaleNoNew({ ...base, lastNewAt: null })).toBe(true);
    expect(isStaleNoNew({ ...base, lastNewAt: null, lastRecordAt: '2026-11-26T00:00:00Z' })).toBe(false);
  });
});

describe('nextHealthRow and summarizeSourceHealth', () => {
  const run = { source: ATL.source, ok: true, rowsSeen: 0, rowsNew: 0, latestRecordAt: null };
  it('a scan run writes healthy with the switch off (unchanged)', () => {
    const prev = process.env.HOLLER_STALE_SOURCE_RULE_ENABLED;
    delete process.env.HOLLER_STALE_SOURCE_RULE_ENABLED;
    try {
      expect(nextHealthRow(ATL, run, NOW).status).toBe('healthy');
    } finally {
      if (prev !== undefined) process.env.HOLLER_STALE_SOURCE_RULE_ENABLED = prev;
    }
  });
  it('a scan run writes stale with the switch on, and a run that stores new rows clears it', () => {
    const prev = process.env.HOLLER_STALE_SOURCE_RULE_ENABLED;
    process.env.HOLLER_STALE_SOURCE_RULE_ENABLED = '1';
    try {
      expect(nextHealthRow(ATL, run, NOW).status).toBe('stale');
      expect(nextHealthRow(ATL, { ...run, rowsSeen: 30, rowsNew: 30, latestRecordAt: '2026-11-27T00:00:00Z' }, NOW).status).toBe('healthy');
    } finally {
      if (prev === undefined) delete process.env.HOLLER_STALE_SOURCE_RULE_ENABLED;
      else process.env.HOLLER_STALE_SOURCE_RULE_ENABLED = prev;
    }
  });
  it('counts keep their old keys with the switch off and gain stale with it on', () => {
    expect(summarizeSourceHealth([ATL], NOW, false).counts).toEqual({ healthy: 1, delayed: 0, degraded: 0, unavailable: 0 });
    const on = summarizeSourceHealth([ATL], NOW, true);
    expect(on.counts).toEqual({ healthy: 0, stale: 1, delayed: 0, degraded: 0, unavailable: 0 });
    expect(on.sources[0].status).toBe('stale');
  });
  it('the ingest monitor raises no alert for it (stale is not an alert)', () => {
    expect(evaluateSources([ATL], NOW)).toEqual([]);
  });
});

describe('write before migration 0041', () => {
  it('withoutStale writes stale rows as delayed and leaves the rest', () => {
    const rows = withoutStale([{ ...ATL, status: 'stale' as const }, { ...ATL, source: 'x', status: 'healthy' as const }]);
    expect(rows.map((r) => r.status)).toEqual(['delayed', 'healthy']);
  });
  it('a status_check refusal is retried with stale written as delayed', async () => {
    const prev = process.env.HOLLER_STALE_SOURCE_RULE_ENABLED;
    process.env.HOLLER_STALE_SOURCE_RULE_ENABLED = 'true';
    const writes: string[][] = [];
    const db = {
      from: () => ({
        select: () => ({ order: () => ({ limit: async () => ({ data: [ATL], error: null }) }) }),
        upsert: async (rows: SourceHealthRow[]) => {
          writes.push(rows.map((r) => r.status));
          return rows.some((r) => r.status === 'stale')
            ? { error: { message: 'new row for relation "holler_source_health" violates check constraint "holler_source_health_status_check"' } }
            : { error: null };
        },
      }),
    } as unknown as Db;
    try {
      const err = await recordSourceHealth(db, [{ source: ATL.source, ok: true, rowsSeen: 0, rowsNew: 0, latestRecordAt: null }], NOW);
      expect(err).toBeNull();
      expect(writes).toEqual([['stale'], ['delayed']]);
    } finally {
      if (prev === undefined) delete process.env.HOLLER_STALE_SOURCE_RULE_ENABLED;
      else process.env.HOLLER_STALE_SOURCE_RULE_ENABLED = prev;
    }
  });
});
