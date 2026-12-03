// Round 44 review (FIX list): one question only, On it cards always in the feed, an email answer moves the card to Done, 3-line messages.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAppPage, runMoatRoute } from './page-harness';
import { saveOutcome } from '@/lib/act/outcome';
import { signActToken } from '@/lib/act/token';
import { makeFake } from './fake';
import { makeDb } from '../moat/fakedb';

vi.mock('server-only', () => ({}));

const DAY = 86_400_000;

describe('review P1-1: one question only', () => {
  it('Got the job, then Sent a quote, then 7 daily moat runs with the switch on: no email at all', async () => {
    const T = Date.parse('2026-11-10T18:00:00Z');
    const iso = (d: number) => new Date(T + d * DAY).toISOString();
    const db = makeDb(
      {
        holler_signal_feedback: [{ user_id: 'u1', signal_id: 2, verdict: 'useful', updated_at: iso(-10) }],
        holler_signals: [{ id: 2, source: 'socrata-austin-permits', kind: 'permit', title: 'New construction permit in Austin', city: 'Austin', state: 'TX', occurred_at: iso(-12) }],
        holler_matches: [{ id: 41, user_id: 'u1', signal_id: 2, status: 'done', created_at: iso(-12) }],
        holler_profiles: [{ user_id: 'u1', business_name: 'Acme', alert_email: true, subscription_status: 'active', trial_ends_at: null, last_notified_at: null, email_verified_at: iso(-30), created_at: iso(-40) }],
        holler_outcome_asks: [],
        holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 2, on_it_at: iso(-8), due_on: null, outcome: null, asked_at: null }],
      },
      { users: { u1: 'u1@example.test' } },
    );
    const answer = makeFake({ holler_act_outcomes: db.tables.holler_act_outcomes, holler_signal_feedback: db.tables.holler_signal_feedback });
    await saveOutcome(answer, { userId: 'u1', matchId: 41, signalId: 2, outcome: 'job', valueUsd: 800, via: 'feed', now: new Date(iso(0)), replace: true });
    await saveOutcome(answer, { userId: 'u1', matchId: 41, signalId: 2, outcome: 'quote', via: 'feed', now: new Date(iso(0)), replace: true });
    expect(db.tables.holler_signal_feedback[0]).toMatchObject({ verdict: 'led_to_work', job_value_usd: 800 });
    for (let d = 1; d <= 7; d++) {
      const run = await runMoatRoute({ db, tables: {}, users: {}, now: iso(d), env: { HOLLER_ACT_ON_CARD: '1' } });
      expect(run.sent, `day ${d}`).toEqual([]);
      expect(run.json).toMatchObject({ ok: true, useful_followup: 'off_act_on_card' });
    }
    expect(db.tables.holler_outcome_asks).toEqual([]);
  });

  it('switch on: a card marked Useful before the switch gets no "Did you get work from this?" email either', async () => {
    const T = Date.parse('2026-11-19T12:00:00Z');
    const run = await runMoatRoute({
      now: new Date(T).toISOString(),
      users: { u1: 'u1@example.test' },
      env: { HOLLER_ACT_ON_CARD: '1' },
      tables: {
        holler_signal_feedback: [{ user_id: 'u1', signal_id: 1, verdict: 'useful', updated_at: new Date(T - 10 * DAY).toISOString() }],
        holler_signals: [{ id: 1, source: 'nws', kind: 'alert', title: 'Storm 1', city: 'Marietta', state: 'GA', occurred_at: new Date(T - 12 * DAY).toISOString() }],
        holler_profiles: [{ user_id: 'u1', business_name: 'Acme', alert_email: true, subscription_status: 'active', trial_ends_at: null, last_notified_at: null, email_verified_at: '2026-10-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z' }],
        holler_outcome_asks: [],
        holler_matches: [],
        holler_act_outcomes: [],
      },
    });
    expect(run.sent).toEqual([]);
    expect(run.tables.holler_outcome_asks).toEqual([]);
  });
});

describe('review P1-2: On it cards always in the feed', () => {
  it('an On it bid older than the 100 newest matches still shows, at the top', async () => {
    const now = '2026-11-30T15:00:00Z';
    const matches: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 120; i++) {
      matches.push({
        id: 1000 + i,
        status: 'new',
        distance_mi: 2,
        draft: null,
        created_at: new Date(Date.parse(now) - i * 600_000).toISOString(),
        alert_hold: null,
        signal_id: 5000 + i,
        signal: { id: 5000 + i, source: 'socrata-austin-violations', kind: 'civic', subtype: 'violation', title: `Code violation in Austin: overgrown yard ${i}`, summary: `${1000 + i * 100} block of MAIN ST | Overgrown yard`, url: null, city: 'Austin', state: 'TX', lat: 30.27, lon: -97.74, occurred_at: new Date(Date.parse(now) - i * 600_000).toISOString(), expires_at: null, severity: 2, categories: ["landscaping"] },
      });
    }
    matches.push({
      id: 77,
      status: 'saved',
      distance_mi: 30,
      draft: null,
      created_at: '2026-11-01T12:00:00Z',
      alert_hold: null,
      signal_id: 318349,
      signal: { id: 318349, source: 'bids-gwinnett', kind: 'contract', subtype: 'bid', title: 'Open bid in Gwinnett County: Fire Station #18 Roof Replacement', summary: null, url: 'https://www.gwinnettcounty.com/bids/RP018-26', city: null, state: 'GA', lat: 33.95, lon: -84.0, occurred_at: '2026-11-01T12:00:00Z', expires_at: '2026-12-20T20:00:00+00:00', severity: 2, categories: ['roofing'], dueDate: '2026-12-20', bidBuyer: 'Gwinnett County Purchasing' },
    });
    const on = await renderAppPage({ matches, now, env: { HOLLER_ACT_ON_CARD: '1' } });
    const first = on.html.indexOf('id="card-');
    expect(on.html.slice(first, first + 12)).toBe('id="card-77"');
    expect(on.html).toContain('Fire Station #18 Roof Replacement');
    expect(on.reads.some((r) => r.startsWith('holler_matches |') && r.includes('status=saved') && r.includes('limit 200'))).toBe(true);
    // Off: the extra read is never made and the old bid stays out, exactly as before.
    const off = await renderAppPage({ matches, now });
    expect(off.html).not.toContain('id="card-77"');
    expect(off.reads.some((r) => r.includes('status=saved'))).toBe(false);
  });
});

describe('review P2-3: an answer from the email moves the card to Done', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('@/lib/supabase/admin');
    vi.resetModules();
  });
  it('POST saves the answer and sets the member\'s own saved match to done; "already" changes no status', async () => {
    vi.resetModules();
    vi.stubEnv('CRON_SECRET', 'sec');
    vi.stubEnv('HOLLER_ACT_ON_CARD', '1');
    const db = makeFake({
      holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 70, outcome: null }],
      holler_signal_feedback: [],
      holler_matches: [{ id: 41, user_id: 'u1', status: 'saved' }, { id: 42, user_id: 'u2', status: 'saved' }],
    });
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => db }));
    const { POST } = await import('@/app/api/act/outcome/route');
    const form = (t: string, a: string) => {
      const f = new FormData();
      f.set('t', t);
      f.set('a', a);
      return f;
    };
    const res = await POST(new Request('https://x/api/act/outcome', { method: 'POST', body: form(signActToken('job', 'u1', 41, 'sec', Date.now()), 'job') }));
    const html = await res.text();
    expect(html).toContain('We moved the card to Done.');
    expect(db.tables.holler_matches).toEqual([{ id: 41, user_id: 'u1', status: 'done' }, { id: 42, user_id: 'u2', status: 'saved' }]);
    // The member moves it back to On it; a second link is "already" and leaves the status alone.
    db.tables.holler_matches[0].status = 'saved';
    const again = await POST(new Request('https://x/api/act/outcome', { method: 'POST', body: form(signActToken('quote', 'u1', 41, 'sec', Date.now()), 'quote') }));
    expect(await again.text()).toContain('Already answered');
    expect(db.tables.holler_matches[0].status).toBe('saved');
  });
});

describe('review P2-5: a copied message is at most 3 lines', () => {
  it('a 4-line model text gives the fixed 3-line message', async () => {
    const { generateMessage, fallbackMessage } = await import('@/lib/ai/draft');
    const { mockModel } = await import('../ai/mock-model');
    const { AiFakeDb } = await import('../ai/fake-db');
    const input = { businessName: 'Acme Landscaping', categories: ['landscaping'], builder: 'Ontivity LLC', title: 'New construction permit in Austin', city: 'Austin' };
    const four = 'Hello Ontivity LLC team,\nI run Acme Landscaping.\nWe do yards in Austin.\nHappy to help.';
    const out = await generateMessage(input, { db: new AiFakeDb() as never, env: {}, model: mockModel(() => four).model });
    expect(out).toMatchObject({ ok: true, draft: fallbackMessage(input), source: 'fallback' });
  });
});
