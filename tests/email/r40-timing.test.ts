// Round 40 (HOLLER_ALERT_PRO_TIMING): Solo alerts batched at 7am and 4pm on the member's clock; Pro near-instant. DST and unknown zones.
import { describe, expect, it } from 'vitest';
import { batchWindowStart, nextBatchWindow, soloBatchDecision } from '@/lib/email/alert-timing';
import { DEFAULT_MEMBER_TZ, localHourMs, memberTimeZone, wallClock } from '@/lib/email/member-time';
import { loadFixtures, PROFILES, runNotify } from './r40-harness';

const at = (iso: string) => new Date(iso);
const solo = (state: string | null, last: string | null = null) => ({ tier: 'starter' as const, state, lastNotifiedAt: last });

describe('member time zone', () => {
  it('from the state of the main area; unknown or empty is America/New_York', () => {
    expect(memberTimeZone('GA')).toBe('America/New_York');
    expect(memberTimeZone('tx')).toBe('America/Chicago');
    expect(memberTimeZone('AZ')).toBe('America/Phoenix');
    expect(memberTimeZone('CA')).toBe('America/Los_Angeles');
    for (const s of [null, undefined, '', 'XX', 'Ontario']) expect(memberTimeZone(s)).toBe(DEFAULT_MEMBER_TZ);
  });
  it('an invalid zone name reads New York time instead of throwing', () => {
    expect(wallClock(Date.parse('2026-12-01T12:20:00Z'), 'Not/AZone').hour).toBe(7);
  });
});

describe('Solo batch windows: 7am and 4pm local, one hour each, once per window', () => {
  it('standard time (December): 7:20am New York is in the morning window, 6:59 is not, 8:00 is not', () => {
    expect(soloBatchDecision(solo('GA'), at('2026-12-01T12:20:00Z')).send).toBe(true);
    expect(soloBatchDecision(solo('GA'), at('2026-12-01T11:59:00Z')).send).toBe(false);
    expect(soloBatchDecision(solo('GA'), at('2026-12-01T13:00:00Z')).send).toBe(false);
    expect(soloBatchDecision(solo('GA'), at('2026-12-01T21:07:00Z')).send).toBe(true); // 4:07pm
  });

  it('daylight time (July): 7am New York is 11:00 UTC', () => {
    expect(soloBatchDecision(solo('NY'), at('2026-07-15T11:07:00Z')).send).toBe(true);
    expect(soloBatchDecision(solo('NY'), at('2026-07-15T12:07:00Z')).send).toBe(false);
    expect(soloBatchDecision(solo('NY'), at('2026-07-15T20:52:00Z')).send).toBe(true); // 4:52pm
  });

  it('the spring-forward day (Mar 8 2026): 7am EDT is 11:00 UTC, not 12:00', () => {
    expect(batchWindowStart(Date.parse('2026-03-08T11:22:00Z'), 'America/New_York')).toBe(Date.parse('2026-03-08T11:00:00Z'));
    expect(soloBatchDecision(solo('GA'), at('2026-03-08T12:07:00Z')).send).toBe(false);
    // The day before is still standard time.
    expect(batchWindowStart(Date.parse('2026-03-07T12:22:00Z'), 'America/New_York')).toBe(Date.parse('2026-03-07T12:00:00Z'));
  });

  it('the fall-back day (Nov 1 2026): 7am EST is 12:00 UTC; 4pm EST is 21:00 UTC', () => {
    expect(batchWindowStart(Date.parse('2026-11-01T12:37:00Z'), 'America/New_York')).toBe(Date.parse('2026-11-01T12:00:00Z'));
    expect(batchWindowStart(Date.parse('2026-11-01T11:37:00Z'), 'America/New_York')).toBeNull();
    expect(batchWindowStart(Date.parse('2026-11-01T21:07:00Z'), 'America/New_York')).toBe(Date.parse('2026-11-01T21:00:00Z'));
  });

  it('Arizona keeps 7am MST all year', () => {
    expect(localHourMs(Date.parse('2026-07-15T15:00:00Z'), 'America/Phoenix', 7)).toBe(Date.parse('2026-07-15T14:00:00Z'));
    expect(localHourMs(Date.parse('2026-01-15T15:00:00Z'), 'America/Phoenix', 7)).toBe(Date.parse('2026-01-15T14:00:00Z'));
  });

  it('unknown state: New York time', () => {
    expect(soloBatchDecision(solo(null), at('2026-12-01T12:20:00Z'))).toMatchObject({ send: true, tz: 'America/New_York' });
    expect(soloBatchDecision(solo('ZZ'), at('2026-12-01T13:20:00Z'))).toMatchObject({ send: false, tz: 'America/New_York' });
  });

  it('once per window: an email already sent inside the window holds the rest until the next one', () => {
    const d = soloBatchDecision(solo('GA', '2026-12-01T12:07:00Z'), at('2026-12-01T12:37:00Z'));
    expect(d.send).toBe(false);
    expect(d.nextWindowMs).toBe(Date.parse('2026-12-01T21:00:00Z'));
    expect(soloBatchDecision(solo('GA', '2026-12-01T11:50:00Z'), at('2026-12-01T12:37:00Z')).send).toBe(true);
  });

  it('after 4pm the next window is tomorrow at 7am local', () => {
    expect(nextBatchWindow(Date.parse('2026-12-01T23:00:00Z'), 'America/New_York')).toBe(Date.parse('2026-12-02T12:00:00Z'));
    expect(nextBatchWindow(Date.parse('2026-12-01T05:00:00Z'), 'America/Chicago')).toBe(Date.parse('2026-12-01T13:00:00Z'));
  });

  it('Pro is never held', () => {
    for (const iso of ['2026-12-01T03:00:00Z', '2026-12-01T12:20:00Z', '2026-03-08T07:30:00Z']) expect(soloBatchDecision({ tier: 'pro', state: 'GA', lastNotifiedAt: null }, at(iso)).send).toBe(true);
  });
});

describe('through the route (switch on)', () => {
  const fx = loadFixtures();
  it('a Solo trial outside the window is held, matches untouched; inside the window it goes', async () => {
    // 2026-12-01T12:20Z is 6:20am in Austin (held) and 7:20am in Marietta (sent).
    const log = await runNotify({ matches: [...fx.a, ...fx.b], profiles: [PROFILES.a, PROFILES.b], now: fx.now, env: { HOLLER_ALERT_PRO_TIMING: '1' } });
    expect(log.emails.map((e) => e.to)).toEqual(['a@member.test']);
    expect(log.json.batch).toEqual({ deferred: 1, sent_in_window: 1 });
    expect(log.writes.some((w) => w.includes('"notified":true') && w.includes('1013'))).toBe(false);
  });
  it('at 7:07am Austin time the held member is emailed', async () => {
    const log = await runNotify({ matches: fx.b, profiles: [PROFILES.b], now: '2026-12-01T13:07:00.000Z', env: { HOLLER_ALERT_PRO_TIMING: '1' } });
    expect(log.emails).toHaveLength(1);
  });
  it('a paid Pro member is emailed at 3am', async () => {
    const log = await runNotify({ matches: fx.c, profiles: [PROFILES.c], now: '2026-12-01T09:00:00.000Z', env: { HOLLER_ALERT_PRO_TIMING: '1' } });
    expect(log.emails).toHaveLength(1);
    expect(log.json.batch).toEqual({ deferred: 0, sent_in_window: 0 });
  });
  it('a member with plan pro on a trial gets Solo timing (effectiveTier)', async () => {
    const log = await runNotify({ matches: fx.c, profiles: [{ ...PROFILES.c, subscription_status: 'trialing', trial_ends_at: '2026-12-20T00:00:00Z' }], now: '2026-12-01T09:00:00.000Z', env: { HOLLER_ALERT_PRO_TIMING: '1' } });
    expect(log.emails).toHaveLength(0);
  });
});
