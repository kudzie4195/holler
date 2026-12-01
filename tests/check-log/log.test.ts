/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: the /check outcome log. The log is fire-and-forget: it never throws, never waits long, and stores no visitor data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import {
  CHECK_VERDICTS, LOG_BUDGET_PER_MIN, LOG_TIMEOUT_MS, buildCheckLogRow, checkLogStats, takeCallerRows, markSignupStarted, newCheckId, pruneCheckLog, resetCheckLogState, validCheckId, writeCheckLog,
  type CheckLogInput,
} from '@/lib/check/log';
import { checkLogEnabled } from '@/lib/check/log-switch';
import { signupLogInputs } from '@/lib/check/log-signup';
import { loadCheckLogReport, summarizeCheckLog, TOP_PAIRS } from '@/lib/check/log-report';
import { DAY, adminOf, iso, newWorld } from './fake-db';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const LATE = new Date('2026-12-01T12:47:31.482Z');
const input = (over: Partial<CheckLogInput> = {}): CheckLogInput => ({ trade: 'roofing', zip: '30303', verdict: 'storm', cell: 'atlanta', lang: 'en', surface: 'check', checkId: null, ...over });

beforeEach(() => resetCheckLogState());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the switch', () => {
  it('is off unless 1, true, on or yes', () => {
    expect(checkLogEnabled({})).toBe(false);
    expect(checkLogEnabled({ HOLLER_CHECK_LOG_ENABLED: '' })).toBe(false);
    expect(checkLogEnabled({ HOLLER_CHECK_LOG_ENABLED: '0' })).toBe(false);
    for (const v of ['1', 'true', 'on', 'yes']) expect(checkLogEnabled({ HOLLER_CHECK_LOG_ENABLED: v })).toBe(true);
  });
});

describe('buildCheckLogRow', () => {
  it('stores only time, trade, ZIP, cell, verdict, language, surface and the opaque id: no visitor field exists', () => {
    const id = newCheckId();
    const row = buildCheckLogRow(input({ checkId: id }), NOW);
    expect(row).toEqual({ trade: 'roofing', zip: '30303', verdict: 'storm', cell: 'atlanta', lang: 'en', surface: 'check', check_id: id, created_at: '2026-12-01T12:00:00.000Z' });
    expect(Object.keys(row!).sort()).toEqual(['cell', 'check_id', 'created_at', 'lang', 'surface', 'trade', 'verdict', 'zip']);
  });
  it('refuses a value the table would refuse (never coerced)', () => {
    for (const bad of [
      input({ zip: '3030' }), input({ zip: '30303-1' }), input({ trade: 'Roofing!' }), input({ trade: '' }), input({ verdict: 'maybe' as never }), input({ lang: 'fr' as never }),
      input({ surface: 'api' as never }), input({ cell: 'At Lanta' }), input({ checkId: 'short' }),
    ]) expect(buildCheckLogRow(bad, NOW)).toBeNull();
    for (const v of CHECK_VERDICTS) expect(buildCheckLogRow(input({ verdict: v }), NOW)).not.toBeNull();
  });
  it('check ids are 32 random hex characters and validate', () => {
    const a = newCheckId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newCheckId()).not.toBe(a);
    expect(validCheckId(a)).toBe(true);
    expect(validCheckId('x')).toBe(false);
    expect(validCheckId(undefined)).toBe(false);
    expect(validCheckId(['a'.repeat(32)])).toBe(false);
  });
});

describe('time and caller limits', () => {
  it('the stored time is rounded down to the hour', () => {
    expect(buildCheckLogRow(input(), LATE)!.created_at).toBe('2026-12-01T12:00:00.000Z');
  });
  it('a caller gets 40 rows a minute, at most; the next minute starts again; no key means no rows', () => {
    expect(takeCallerRows('a', 12, NOW.getTime())).toBe(true);
    expect(takeCallerRows('a', 12, NOW.getTime())).toBe(true);
    expect(takeCallerRows('a', 12, NOW.getTime())).toBe(true);
    expect(takeCallerRows('a', 12, NOW.getTime())).toBe(false);
    expect(checkLogStats.limited).toBe(1);
    expect(takeCallerRows('b', 12, NOW.getTime())).toBe(true);
    expect(takeCallerRows('a', 12, NOW.getTime() + 61_000)).toBe(true);
    expect(takeCallerRows(null, 1)).toBe(false);
  });
});

describe('writeCheckLog never blocks or breaks /check', () => {
  it('writes one row and counts it', async () => {
    const w = newWorld();
    await writeCheckLog(input(), { db: adminOf(w), now: NOW });
    expect(w.tables.holler_check_log).toHaveLength(1);
    expect(checkLogStats.written).toBe(1);
  });
  it('a database error is counted, not thrown', async () => {
    const w = newWorld();
    w.fail.push({ table: 'holler_check_log', op: 'insert', code: '42P01' });
    await expect(writeCheckLog(input(), { db: adminOf(w), now: NOW })).resolves.toBeUndefined();
    expect(checkLogStats).toMatchObject({ failed: 1, written: 0, lastErrorCode: '42P01' });
  });
  it('a client that throws, or whose call throws synchronously, is counted, not thrown', async () => {
    await expect(writeCheckLog(input(), { db: { from: () => { throw new Error('boom'); } } as any, now: NOW })).resolves.toBeUndefined();
    await expect(writeCheckLog(input(), { db: { from: () => ({ insert: () => Promise.reject(new Error('net')) }) } as any, now: NOW })).resolves.toBeUndefined();
    expect(checkLogStats.failed).toBe(2);
  });
  it('a database that never answers is given up on after LOG_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    const hang = { from: () => ({ insert: () => new Promise(() => undefined) }) } as any;
    let done = false;
    const p = writeCheckLog(input(), { db: hang, now: NOW }).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(LOG_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await p;
    expect(done).toBe(true);
  });
  it('a row that is not in stored shape is dropped and counted, with no database call', async () => {
    const from = vi.fn();
    await writeCheckLog(input({ zip: 'abc' }), { db: { from } as any, now: NOW });
    expect(from).not.toHaveBeenCalled();
    expect(checkLogStats.dropped).toBe(1);
  });
  it(`drops writes above ${LOG_BUDGET_PER_MIN} a minute in one instance, and the next minute starts again`, async () => {
    const w = newWorld();
    const db = adminOf(w);
    for (let i = 0; i < LOG_BUDGET_PER_MIN + 30; i++) await writeCheckLog(input(), { db, now: NOW });
    expect(w.tables.holler_check_log).toHaveLength(LOG_BUDGET_PER_MIN);
    expect(checkLogStats.dropped).toBe(30);
    await writeCheckLog(input(), { db, now: new Date(NOW.getTime() + 61_000) });
    expect(w.tables.holler_check_log).toHaveLength(LOG_BUDGET_PER_MIN + 1);
  });
  it('the sign-up line asks on every keystroke: the same answer inside a minute is one row; a different trade is another', async () => {
    const w = newWorld();
    const db = adminOf(w);
    const s = input({ surface: 'signup' });
    await writeCheckLog(s, { db, now: NOW });
    await writeCheckLog(s, { db, now: new Date(NOW.getTime() + 20_000) });
    await writeCheckLog(input({ surface: 'signup', trade: 'plumbing' }), { db, now: NOW });
    await writeCheckLog(s, { db, now: new Date(NOW.getTime() + 61_000) });
    expect(w.tables.holler_check_log).toHaveLength(3);
    expect(checkLogStats.deduped).toBe(1);
  });
});

describe('sign-up tie-in: markSignupStarted', () => {
  it('stamps the row of that check id once; opening the page again changes nothing', async () => {
    const w = newWorld();
    const db = adminOf(w);
    const id = newCheckId();
    await writeCheckLog(input({ checkId: id }), { db, now: NOW });
    await markSignupStarted(id, { db, now: new Date(NOW.getTime() + 60_000) });
    await markSignupStarted(id, { db, now: new Date(NOW.getTime() + 120_000) });
    expect(w.tables.holler_check_log[0].signup_started_at).toBe('2026-12-01T12:00:00.000Z'); // rounded to the hour
  });
  it('a bad id, a missing table or a throwing client does nothing and throws nothing', async () => {
    const w = newWorld();
    const from = vi.fn();
    await markSignupStarted('nope', { db: { from } as any });
    await markSignupStarted(['x'], { db: { from } as any });
    expect(from).not.toHaveBeenCalled();
    w.fail.push({ table: 'holler_check_log', op: 'update', code: '42P01' });
    await expect(markSignupStarted(newCheckId(), { db: adminOf(w), now: NOW })).resolves.toBeUndefined();
    await expect(markSignupStarted(newCheckId(), { db: { from: () => { throw new Error('x'); } } as any })).resolves.toBeUndefined();
  });
});

describe('prune', () => {
  it('deletes rows older than 180 days and keeps the rest', async () => {
    const w = newWorld();
    w.tables.holler_check_log = [
      { check_id: 'a', created_at: iso(NOW.getTime() - 181 * DAY) },
      { check_id: 'b', created_at: iso(NOW.getTime() - 179 * DAY) },
    ];
    expect(await pruneCheckLog({ db: adminOf(w), now: NOW })).toBe(true);
    expect(w.tables.holler_check_log.map((r) => r.check_id)).toEqual(['b']);
  });
  it('a failure is false, never a throw', async () => {
    const w = newWorld();
    w.fail.push({ table: 'holler_check_log', op: 'delete' });
    expect(await pruneCheckLog({ db: adminOf(w), now: NOW })).toBe(false);
  });
});

describe('signupLogInputs (the sign-up coverage line)', () => {
  it('one row per picked trade, with the /check verdict, surface signup and no id', () => {
    const rows = signupLogInputs('30303', ['roofing', 'plumbing', 'roofing'], 'es');
    expect(rows.map((r) => [r.trade, r.verdict])).toEqual([['roofing', 'storm'], ['plumbing', 'waitlist']]);
    expect(rows.every((r) => r.surface === 'signup' && r.lang === 'es' && r.checkId === null && r.zip === '30303')).toBe(true);
  });
  it('an unknown ZIP, a bad ZIP or no trade logs nothing', () => {
    expect(signupLogInputs('00000', ['roofing'], 'en')).toEqual([]);
    expect(signupLogInputs('abc', ['roofing'], 'en')).toEqual([]);
    expect(signupLogInputs('30303', [], 'en')).toEqual([]);
    expect(signupLogInputs('30303', ['Not A Trade!'], 'en')).toEqual([]);
  });
  it('an outside ZIP is the verdict outside', () => {
    expect(signupLogInputs('43215', ['roofing'], 'en')[0].verdict).toBe('outside');
  });
});

describe('the owner view', () => {
  const row = (daysAgo: number, trade: string, zip: string, verdict: string, started = false) => ({
    created_at: iso(NOW.getTime() - daysAgo * DAY), trade, zip, verdict, cell: verdict === 'outside' ? null : 'atlanta', signup_started_at: started ? iso(NOW.getTime() - daysAgo * DAY + 60_000) : null,
  });
  it('splits the last 7 and 30 days by verdict, and counts the sign-up page opens', () => {
    const r = summarizeCheckLog([row(1, 'roofing', '30303', 'storm', true), row(6, 'roofing', '30303', 'storm'), row(8, 'plumbing', '30303', 'waitlist'), row(2, 'painting', '60601', 'live'), row(29, 'roofing', '43215', 'outside')], NOW);
    expect(r.last7).toMatchObject({ total: 3, signupStarted: 1, byVerdict: { storm: 2, live: 1, waitlist: 0 } });
    expect(r.last30).toMatchObject({ total: 5, signupStarted: 1, byVerdict: { storm: 2, live: 1, waitlist: 1, outside: 1 } });
  });
  it('the top list is the pairs that are not live, most asked first, at most 20, never a live pair', () => {
    const rows = [row(1, 'painting', '60601', 'live'), row(1, 'painting', '60601', 'live'), row(1, 'painting', '60601', 'live')];
    for (let i = 0; i < 25; i++) for (let k = 0; k <= i; k++) rows.push(row(2, 'roofing', String(30000 + i), 'storm'));
    const r = summarizeCheckLog(rows, NOW);
    expect(r.topNotLive).toHaveLength(TOP_PAIRS);
    expect(r.topNotLive[0]).toMatchObject({ zip: '30024', asked: 25 });
    expect(r.topNotLive.every((p) => p.trade === 'roofing')).toBe(true);
    expect(r.topNotLive.map((p) => p.asked)).toEqual([...r.topNotLive.map((p) => p.asked)].sort((a, b) => b - a));
  });
  it('reads the last 30 days from the table; a missing table is readable:false, never zeros', async () => {
    const w = newWorld();
    w.tables.holler_check_log = [{ id: 1, ...row(1, 'roofing', '30303', 'storm') }, { id: 2, ...row(40, 'roofing', '30303', 'storm') }];
    const ok = await loadCheckLogReport(adminOf(w), NOW);
    expect(ok.readable).toBe(true);
    expect(ok.last30.total).toBe(1);
    w.fail.push({ table: 'holler_check_log', op: 'select', code: '42P01' });
    expect((await loadCheckLogReport(adminOf(w), NOW)).readable).toBe(false);
  });
  it('shows no visitor data: the report has counts, trades, ZIPs and cells only', () => {
    const r = summarizeCheckLog([row(1, 'roofing', '30303', 'storm', true)], NOW);
    expect(JSON.stringify(r)).not.toMatch(/\b(ip|user_agent|agent|email|check_id|user)\b/i);
  });
});
