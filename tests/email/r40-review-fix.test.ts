// Round 40 review fixes: P2-2 (still-open bids must have been emailed), P2-3 (recap-only members skip the quiet-week email), P3 copy.
import { describe, expect, it } from 'vitest';
import { readStillOpen } from '@/lib/email/alert-v2-data';
import { renderAlertV2 } from '@/lib/email/alert-v2';
import { EN_ALERTS } from '@/lib/i18n/en-alerts';
import { ES_ALERTS } from '@/lib/i18n/es-alerts';
import { loadFixtures, PROFILES, runNotify, type ScenarioProfile } from './r40-harness';

/** A chainable fake: holler_matches answers `rows`, holler_alert_log answers `emailed` (or an error when null). */
function fakeDb(rows: unknown[], emailed: number[] | null) {
  return {
    from(table: string) {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'gte', 'order', 'limit', 'not']) q[m] = () => q;
      q.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(
          table === 'holler_alert_log'
            ? emailed === null
              ? { data: null, error: { code: '42P01', message: 'relation does not exist' } }
              : { data: emailed.map((signal_id) => ({ signal_id })), error: null }
            : { data: rows, error: null },
        ).then(res);
      return q;
    },
  };
}

const now = new Date('2026-12-01T15:00:00Z');
const bidRow = (over: Record<string, unknown> = {}) => ({
  id: 9,
  status: 'new',
  alert_hold: null,
  signal: { id: 77, title: 'Open bid in Tucker: Roof Replacement', source: 'bids-tucker', kind: 'civic', url: 'https://x.gov/b', expires_at: null, subtype: 'bid', dueDate: '2026-12-20', categories: ['roofing'] },
  ...over,
});

describe('review P2-2: readStillOpen counts only bids that were really emailed', () => {
  process.env.HOLLER_BIDS_ENABLED = '1';
  it("the reviewer's probe: an alert_hold='background' bid is not returned, so no 'Still open' line", async () => {
    const out = await readStillOpen(fakeDb([bidRow({ alert_hold: 'background' })], [77]) as never, 'u', now, ['roofing']);
    expect(out).toEqual([]);
    const mail = renderAlertV2({ businessName: 'X', items: [{ kind: 'civic', source: 'socrata-austin-violations', subtype: 'violation', title: 'Code violation in Austin: overgrown yard', summary: '1200 block of E 7TH ST', place: 'Austin, TX', occurredAt: '2026-11-30T12:00:00Z', label: 'act_now', matchId: 5 }], appUrl: 'https://localholler.com/app', unsubscribeUrl: 'https://u', now, stage: 'later', lastAlertAt: '2026-11-30T21:00:00Z', timeZone: 'America/New_York', stillOpen: out });
    expect(mail.text).not.toContain('Still open');
  });
  it('an emailed, unheld bid whose label is an alert label is returned', async () => {
    const out = await readStillOpen(fakeDb([bidRow()], [77]) as never, 'u', now, ['roofing']);
    expect(out.map((b) => b.title)).toEqual(['Open bid in Tucker: Roof Replacement']);
  });
  it('not in the alert log as emailed: not returned', async () => {
    expect(await readStillOpen(fakeDb([bidRow()], []) as never, 'u', now, ['roofing'])).toEqual([]);
  });
  it('alert log unreadable: the hold and label rules alone decide', async () => {
    expect(await readStillOpen(fakeDb([bidRow()], null) as never, 'u', now, ['roofing'])).toHaveLength(1);
    expect(await readStillOpen(fakeDb([bidRow({ alert_hold: 'background' })], null) as never, 'u', now, ['roofing'])).toEqual([]);
  });
  it('a notified match that is not a bid is ignored', async () => {
    const permit = bidRow({ signal: { ...bidRow().signal, id: 79, subtype: 'permit', source: 'socrata-austin-permits', kind: 'permit', title: 'New construction permit in Austin' } });
    expect(await readStillOpen(fakeDb([permit], [79]) as never, 'u', now, ['roofing'])).toEqual([]);
  });
});

describe('review P2-3: recap-only members get no quiet-week email', () => {
  const fx = loadFixtures();
  const quietMember = (mode: string | null): ScenarioProfile => ({ ...PROFILES.b, created_at: '2026-10-01T00:00:00Z', last_notified_at: '2026-11-20T00:00:00Z', alert_mode: mode, last_recap_at: null });
  const env = { HOLLER_QUIET_WEEK_ENABLED: '1', HOLLER_WEEKLY_RECAP: '1' };
  it('control: a member with every alert on gets the quiet-week email', async () => {
    const log = await runNotify({ matches: [], profiles: [quietMember(null)], now: '2026-12-02T15:00:00.000Z', env });
    // The fake answers both quiet-week candidate reads (never notified, notified long ago) with the same row, so it may send twice.
    expect((log.json.quiet as { sent: number }).sent).toBeGreaterThan(0);
  });
  it('a recap-only member is skipped (no pending match, same week)', async () => {
    const log = await runNotify({ matches: [], profiles: [quietMember('recap_only')], now: '2026-12-02T15:00:00.000Z', env });
    expect((log.json.quiet as { sent: number }).sent).toBe(0);
    expect(log.emails).toHaveLength(0);
  });
  it('a recap-only member is skipped on a run that also sent alerts to others', async () => {
    const log = await runNotify({ matches: fx.a, profiles: [PROFILES.a, quietMember('recap_only')], now: '2026-12-02T12:20:00.000Z', env });
    expect(log.emails.map((e) => e.to)).toEqual(['a@member.test']);
    expect((log.json.quiet as { sent: number }).sent).toBe(0);
  });
  it('with the recap switch off, the quiet-week skip set is untouched (no alert_mode read)', async () => {
    const log = await runNotify({ matches: [], profiles: [quietMember(null)], now: '2026-12-02T15:00:00.000Z', env: { HOLLER_QUIET_WEEK_ENABLED: '1' } });
    expect(log.reads.some((r) => r.includes('alert_mode'))).toBe(false);
  });
});

describe('review P3: the footer line stays true for batched Solo members', () => {
  it('no "only when" timing claim', () => {
    expect(EN_ALERTS['alerts.nothing_else_tail']).toBe('Holler reads public records through the day and emails you about the ones that match.');
    expect(EN_ALERTS['alerts.nothing_else_tail']).not.toMatch(/only when|as soon as|right away|instantly/i);
    expect(ES_ALERTS['alerts.nothing_else_tail']).not.toMatch(/solo cuando|de inmediato|al instante/i);
  });
});
