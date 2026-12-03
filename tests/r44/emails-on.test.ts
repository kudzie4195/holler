// Round 44: the bid reminder line in the alert email (v2 only) and the recap's results line, through the REAL notify route
// (tests/email/r40-harness.ts), plus the results counts on their own.
import { describe, expect, it, vi } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type FixtureMatch, type ScenarioProfile } from '../email/r40-harness';
import { actResultsOf, monthStartIso } from '@/lib/act/results';
import { renderRecap } from '@/lib/email/weekly-recap';
import { RECAP_ACTIONS } from '@/lib/email/recap-token';

vi.mock('server-only', () => ({}));

const fx = loadFixtures();
const later = (p: ScenarioProfile): ScenarioProfile => ({ ...p, last_notified_at: '2026-11-30T21:00:00Z' });
// fx.a[0]: Gwinnett "Fire Station #1" bid, due 2026-12-03 (Thursday). fx.now is 2026-12-01 12:20Z (7:20am in Marietta).
const savedBid = (m: FixtureMatch): FixtureMatch => ({ ...m, id: 7001, status: 'saved' } as FixtureMatch);

describe('bid reminder in the alert email', () => {
  it('v2 on, switch on: one "Due Thu: <title>" line for an On it bid due within 3 days, stamped once after the send', async () => {
    const log = await runNotify({ matches: [fx.a[1]], profiles: [later(PROFILES.a)], now: fx.now, env: { HOLLER_ALERT_CARDS_V2: '1', HOLLER_ACT_ON_CARD: '1' }, notifiedMatches: [], recapMatches: [savedBid(fx.a[0])] });
    const e = log.emails[0];
    expect(e.text).toContain('Coming due\nDue Thu: Fire Station #18 Roof Replacement');
    expect(e.html).toContain('Due Thu: Fire Station #18 Roof Replacement');
    expect(log.reads.some((r) => r.startsWith('holler_matches | id, signal_id, status, signal:') && r.includes('eq:status=saved'))).toBe(true);
    expect(log.reads.some((r) => r.startsWith('holler_act_outcomes | match_id, reminded_at, outcome'))).toBe(true);
    const stamp = log.writes.filter((w) => w.startsWith('holler_act_outcomes upsert'));
    expect(stamp).toHaveLength(1);
    expect(stamp[0]).toContain('"match_id":7001');
    expect(stamp[0]).toContain(`"reminded_at":"${fx.now}"`);
  });

  it('a bid due in more than 3 days, or not On it: no line', async () => {
    const far = { ...savedBid(fx.a[1]), id: 7003 } as FixtureMatch;
    const log = await runNotify({ matches: [fx.a[1]], profiles: [later(PROFILES.a)], now: fx.now, env: { HOLLER_ALERT_CARDS_V2: '1', HOLLER_ACT_ON_CARD: '1' }, notifiedMatches: [], recapMatches: [far, { ...fx.a[0], id: 7002, status: 'new' } as FixtureMatch] });
    expect(log.emails[0].text).not.toContain('Coming due');
    expect(log.writes.some((w) => w.startsWith('holler_act_outcomes'))).toBe(false);
  });

  it('v2 off: no reminder read at all, the legacy digest is untouched', async () => {
    const log = await runNotify({ matches: [fx.a[1]], profiles: [later(PROFILES.a)], now: fx.now, env: { HOLLER_ACT_ON_CARD: '1' }, recapMatches: [savedBid(fx.a[0])] });
    expect(log.emails[0].text).not.toContain('Coming due');
    expect(log.reads.some((r) => r.includes('holler_act_outcomes'))).toBe(false);
  });

  it('Spanish', async () => {
    const log = await runNotify({ matches: [fx.a[1]], profiles: [{ ...later(PROFILES.a), language: 'es' }], now: fx.now, env: { HOLLER_ALERT_CARDS_V2: '1', HOLLER_ACT_ON_CARD: '1' }, notifiedMatches: [], recapMatches: [savedBid(fx.a[0])] });
    expect(log.emails[0].text).toContain('Por vencer\nVence el jue: Fire Station #18 Roof Replacement');
  });
});

describe('recap results', () => {
  const since = monthStartIso(new Date('2026-11-30T13:20:00Z'), 'America/Chicago');
  it('month start is the 1st on the member clock', () => {
    expect(since).toBe('2026-11-01T00:00:00.000Z');
    expect(monthStartIso(new Date('2026-12-01T03:00:00Z'), 'America/Chicago')).toBe('2026-11-01T00:00:00.000Z');
  });
  it('hidden with zero answers; counts only what the member reported', () => {
    expect(actResultsOf([], since)).toBeNull();
    expect(actResultsOf([{ on_it_at: '2026-11-10T00:00:00Z', outcome: null, answered_at: null }], since)).toBeNull();
    // An answer from last month does not count this month.
    expect(actResultsOf([{ on_it_at: '2026-10-10T00:00:00Z', outcome: 'job', value_usd: 500, answered_at: '2026-10-20T00:00:00Z' }], since)).toBeNull();
    expect(
      actResultsOf(
        [
          { on_it_at: '2026-11-03T00:00:00Z', outcome: 'job', value_usd: 1200, answered_at: '2026-11-12T00:00:00Z' },
          { on_it_at: '2026-11-04T00:00:00Z', outcome: 'job', value_usd: null, answered_at: '2026-11-12T00:00:00Z' },
          { on_it_at: '2026-11-05T00:00:00Z', outcome: 'quote', answered_at: '2026-11-13T00:00:00Z' },
          { on_it_at: '2026-11-06T00:00:00Z', outcome: 'no_luck', answered_at: '2026-11-14T00:00:00Z' },
          { on_it_at: '2026-11-07T00:00:00Z', outcome: null, answered_at: null },
        ],
        since,
      ),
    ).toEqual({ onIt: 5, quotes: 1, jobs: 2, amountUsd: 1200 });
  });
  it('the recap prints the line only when results are passed', () => {
    const links = Object.fromEntries(RECAP_ACTIONS.map((a) => [a, `https://x/${a}`])) as Record<(typeof RECAP_ACTIONS)[number], string>;
    const base = { businessName: 'Acme', rows: [], appUrl: 'https://x/app', unsubscribeUrl: 'https://x/u', links, now: new Date('2026-11-30T13:20:00Z'), homePlace: '60614', week: 3, trialDay: null, recapOnly: false };
    const none = renderRecap(base);
    expect(none.text).not.toContain('Your results this month');
    const withR = renderRecap({ ...base, results: { onIt: 4, quotes: 2, jobs: 1, amountUsd: 3500 } });
    expect(withR.text).toContain('Your results this month\n4 on it · 2 quotes sent · 1 jobs, about $3,500\nCounts only what you reported.');
    expect(withR.html).toContain('Your results this month');
    const es = renderRecap({ ...base, lang: 'es', results: { onIt: 4, quotes: 2, jobs: 1, amountUsd: 0 } });
    expect(es.text).toContain('Sus resultados este mes\n4 en curso · 2 presupuestos enviados · 1 trabajos');
  });
  it('through the notify run (recap on, switch on): a member with no answers gets no results line', async () => {
    const log = await runNotify({
      matches: [],
      profiles: [{ ...PROFILES.c, last_notified_at: '2026-11-29T21:00:00Z' }],
      now: '2026-11-30T13:20:00.000Z',
      env: { HOLLER_WEEKLY_RECAP: '1', HOLLER_ACT_ON_CARD: '1' },
      recapMatches: fx.c,
    });
    const recap = log.emails.find((e) => /recap|week/i.test(e.subject) || e.text.includes('Did any alert turn into work'));
    expect(recap).toBeTruthy();
    expect(recap!.text).not.toContain('Your results this month');
    expect(log.reads.some((r) => r.startsWith('holler_act_outcomes | on_it_at, outcome, value_usd, answered_at'))).toBe(true);
  });
});
