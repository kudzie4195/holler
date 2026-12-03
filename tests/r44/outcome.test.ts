// Round 44: the outcome store (lib/act/outcome.ts), its idempotence, and the server actions' ownership checks (app/app/actions.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadOutcomes, markOnIt, saveOutcome } from '@/lib/act/outcome';
import { makeFake, MISSING } from './fake';

vi.mock('server-only', () => ({}));
const NOW = new Date('2026-11-30T15:00:00Z');
const base = { userId: 'u1', matchId: 41, signalId: 70, via: 'feed' as const, now: NOW, replace: true };

describe('saveOutcome', () => {
  it('stores one row per member and match; the same answer twice changes nothing; a new answer replaces it', async () => {
    const db = makeFake({ holler_act_outcomes: [], holler_signal_feedback: [] });
    expect(await saveOutcome(db, { ...base, outcome: 'quote' })).toBe('recorded');
    expect(await saveOutcome(db, { ...base, outcome: 'quote' })).toBe('recorded');
    expect(db.tables.holler_act_outcomes).toHaveLength(1);
    expect(db.tables.holler_act_outcomes[0]).toMatchObject({ user_id: 'u1', match_id: 41, signal_id: 70, outcome: 'quote', value_usd: null, answered_via: 'feed', answered_at: NOW.toISOString() });
    expect(await saveOutcome(db, { ...base, outcome: 'job', valueUsd: 2500 })).toBe('recorded');
    expect(db.tables.holler_act_outcomes).toHaveLength(1);
    expect(db.tables.holler_act_outcomes[0]).toMatchObject({ outcome: 'job', value_usd: 2500 });
  });

  it('keeps "I\'m on it" time and asked time when an answer is written', async () => {
    const db = makeFake({ holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: '2026-11-20T00:00:00Z', asked_at: '2026-11-27T00:00:00Z', outcome: null }] });
    await saveOutcome(db, { ...base, outcome: 'no_luck' });
    expect(db.tables.holler_act_outcomes[0]).toMatchObject({ on_it_at: '2026-11-20T00:00:00Z', asked_at: '2026-11-27T00:00:00Z', outcome: 'no_luck' });
  });

  it('an amount only with "Got the job"; whole dollars 0 to 1,000,000; anything else is refused', async () => {
    const db = makeFake({ holler_act_outcomes: [], holler_signal_feedback: [] });
    expect(await saveOutcome(db, { ...base, outcome: 'quote', valueUsd: 900 })).toBe('recorded');
    expect(db.tables.holler_act_outcomes[0].value_usd).toBeNull();
    for (const v of [-1, 1.5, 1_000_001, '300']) expect(await saveOutcome(db, { ...base, outcome: 'job', valueUsd: v })).toBe('invalid');
    for (const o of ['yes', 'led_to_work', '', null]) expect(await saveOutcome(db, { ...base, outcome: o })).toBe('invalid');
    expect(await saveOutcome(db, { ...base, matchId: 0, outcome: 'job' })).toBe('invalid');
  });

  it('the email path: the first answer stands, a later link is "already", an unknown match is "none"', async () => {
    const db = makeFake({ holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 70, outcome: null }], holler_signal_feedback: [] });
    const email = { userId: 'u1', matchId: 41, via: 'email' as const, now: NOW, replace: false };
    expect(await saveOutcome(db, { ...email, outcome: 'job' })).toBe('recorded');
    expect(await saveOutcome(db, { ...email, outcome: 'no_luck' })).toBe('already');
    expect(db.tables.holler_act_outcomes[0]).toMatchObject({ outcome: 'job', answered_via: 'email' });
    expect(await saveOutcome(db, { ...email, matchId: 999, outcome: 'job' })).toBe('none');
    // Another member's link for the same match id finds no row of theirs.
    expect(await saveOutcome(db, { ...email, userId: 'u2', outcome: 'job' })).toBe('none');
  });

  it('"Got the job" also writes led_to_work with the amount; taking it back deletes that row, never moving it to useful (review 2)', async () => {
    const db = makeFake({ holler_act_outcomes: [], holler_signal_feedback: [{ user_id: 'u2', signal_id: 70, verdict: 'led_to_work', job_value_usd: 50 }] });
    await saveOutcome(db, { ...base, outcome: 'job', valueUsd: 1200 });
    expect(db.tables.holler_signal_feedback[1]).toEqual({ user_id: 'u1', signal_id: 70, verdict: 'led_to_work', job_value_usd: 1200 });
    await saveOutcome(db, { ...base, outcome: 'quote' });
    // Only this member's row goes; another member's job on the same record stays.
    expect(db.tables.holler_signal_feedback).toEqual([{ user_id: 'u2', signal_id: 70, verdict: 'led_to_work', job_value_usd: 50 }]);
    expect(db.writes.some((w: { op: string; payload: unknown }) => w.op === 'update')).toBe(false);
    // A quote after a quote (no job before) deletes nothing.
    const n = db.writes.length;
    await saveOutcome(db, { ...base, outcome: 'no_luck' });
    expect(db.writes.slice(n).some((w: { op: string; table: string }) => w.table === 'holler_signal_feedback')).toBe(false);
    // A quote never touches a feedback row that is not led_to_work.
    const db2 = makeFake({ holler_act_outcomes: [], holler_signal_feedback: [{ user_id: 'u1', signal_id: 70, verdict: 'not_relevant', job_value_usd: null }] });
    await saveOutcome(db2, { ...base, outcome: 'quote' });
    expect(db2.tables.holler_signal_feedback[0].verdict).toBe('not_relevant');
  });

  it('before migration 0046: not_ready, no throw; reads give nothing', async () => {
    const db = makeFake({}, { fail: { holler_act_outcomes: MISSING } });
    expect(await saveOutcome(db, { ...base, outcome: 'job' })).toBe('not_ready');
    expect((await loadOutcomes(db, 'u1', [41])).size).toBe(0);
    expect(await markOnIt(db, { userId: 'u1', matchId: 41, signalId: 70, now: NOW })).toBe(false);
  });

  it('loadOutcomes returns only the member\'s own valid answers', async () => {
    const db = makeFake({
      holler_act_outcomes: [
        { user_id: 'u1', match_id: 41, outcome: 'job', value_usd: 800 },
        { user_id: 'u1', match_id: 42, outcome: null },
        { user_id: 'u2', match_id: 43, outcome: 'quote' },
      ],
    });
    const m = await loadOutcomes(db, 'u1', [41, 42, 43]);
    expect([...m.entries()]).toEqual([[41, { outcome: 'job', valueUsd: 800 }]]);
  });

  it('markOnIt moves the time on a second tap and keeps one row; a bid keeps its due day', async () => {
    const db = makeFake({ holler_act_outcomes: [] });
    await markOnIt(db, { userId: 'u1', matchId: 41, signalId: 70, now: NOW });
    await markOnIt(db, { userId: 'u1', matchId: 41, signalId: 70, now: new Date('2026-12-01T00:00:00Z') });
    expect(db.tables.holler_act_outcomes).toEqual([{ user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: '2026-12-01T00:00:00.000Z', due_on: null }]);
    await markOnIt(db, { userId: 'u1', matchId: 42, signalId: 71, now: NOW, dueOn: '2026-12-03' });
    await markOnIt(db, { userId: 'u1', matchId: 43, signalId: 72, now: NOW, dueOn: 'Dec 3' });
    expect(db.tables.holler_act_outcomes.map((r: { due_on: unknown }) => r.due_on)).toEqual([null, '2026-12-03', null]);
  });

  it('"Got the job" with no amount never erases an amount given earlier (review P2-4)', async () => {
    const db = makeFake({ holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 70, outcome: 'job', value_usd: 900 }], holler_signal_feedback: [{ user_id: 'u1', signal_id: 70, verdict: 'led_to_work', job_value_usd: 900 }] });
    expect(await saveOutcome(db, { ...base, outcome: 'job', valueUsd: null })).toBe('recorded');
    expect(db.tables.holler_signal_feedback[0].job_value_usd).toBe(900);
    expect(db.tables.holler_act_outcomes[0].value_usd).toBe(900);
    // An amount from the old "Led to work" answer survives a first "Got the job" too.
    const db2 = makeFake({ holler_act_outcomes: [], holler_signal_feedback: [{ user_id: 'u1', signal_id: 70, verdict: 'led_to_work', job_value_usd: 4000 }] });
    await saveOutcome(db2, { ...base, outcome: 'job' });
    expect(db2.tables.holler_signal_feedback[0]).toEqual({ user_id: 'u1', signal_id: 70, verdict: 'led_to_work', job_value_usd: 4000 });
    // A new amount does replace it; a non-job answer clears the card's own amount.
    await saveOutcome(db2, { ...base, outcome: 'job', valueUsd: 4500 });
    expect(db2.tables.holler_signal_feedback[0].job_value_usd).toBe(4500);
    await saveOutcome(db2, { ...base, outcome: 'no_luck' });
    expect(db2.tables.holler_act_outcomes[0].value_usd).toBeNull();
  });
});

describe('server actions with the switch on', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('@/lib/supabase/server');
    vi.doUnmock('@/lib/supabase/admin');
    vi.doUnmock('@/lib/auth/session');
    vi.resetModules();
  });

  async function load(memberMatches: Array<{ id: number; user_id: string; signal_id: number; status?: string }>, env: Record<string, string> = { HOLLER_ACT_ON_CARD: '1' }) {
    vi.resetModules();
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const member = makeFake({ holler_matches: memberMatches.map((m) => ({ status: 'new', ...m })) });
    const admin = makeFake({ holler_act_outcomes: [], holler_signal_feedback: [] });
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => member }));
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin }));
    vi.doMock('@/lib/auth/session', () => ({ getUser: async () => ({ id: 'u1' }) }));
    const actions = await import('@/app/app/actions');
    return { actions, member, admin };
  }

  it('"I\'m on it" saves the status and stamps on_it_at; other statuses stamp nothing', async () => {
    const { actions, member, admin } = await load([{ id: 41, user_id: 'u1', signal_id: 70 }]);
    member.tables.holler_signals = [{ id: 70, source: 'socrata-austin-permits', kind: 'permit', subtype: 'permit', title: 'New construction permit in Austin' }];
    expect(await actions.setMatchStatus(41, 'saved')).toEqual({ ok: true });
    expect(member.tables.holler_matches[0].status).toBe('saved');
    expect(admin.tables.holler_act_outcomes).toHaveLength(1);
    expect(admin.tables.holler_act_outcomes[0]).toMatchObject({ user_id: 'u1', match_id: 41, signal_id: 70 });
    expect(await actions.setMatchStatus(41, 'done')).toEqual({ ok: true });
    expect(await actions.setMatchStatus(41, 'dismissed')).toEqual({ ok: true });
    expect(admin.writes.filter((w: { table: string }) => w.table === 'holler_act_outcomes')).toHaveLength(1);
    expect(admin.tables.holler_act_outcomes[0].due_on).toBeNull();
  });

  it('"I\'m on it" on a bid copies its due day from the member\'s own record', async () => {
    const { actions, member, admin } = await load([{ id: 42, user_id: 'u1', signal_id: 71 }]);
    member.tables.holler_signals = [{ id: 71, source: 'bids-gwinnett', kind: 'contract', subtype: 'bid', title: 'Open bid in Gwinnett County: Roof', dueDate: '2026-12-03', expires_at: '2026-12-03T20:00:00Z' }];
    expect(await actions.setMatchStatus(42, 'saved')).toEqual({ ok: true });
    expect(admin.tables.holler_act_outcomes[0]).toMatchObject({ match_id: 42, due_on: '2026-12-03' });
  });

  it('another member\'s match: nothing saved, nothing stamped', async () => {
    const { actions, admin } = await load([{ id: 41, user_id: 'u2', signal_id: 70 }]);
    expect(await actions.setMatchStatus(41, 'saved')).toEqual({ ok: false });
    expect(admin.writes).toHaveLength(0);
    expect(await actions.submitOutcome(41, 'job', 500)).toEqual({ ok: false, error: 'no_match' });
    expect(admin.writes).toHaveLength(0);
  });

  it('submitOutcome saves the member\'s answer for their own match', async () => {
    const { actions, admin } = await load([{ id: 41, user_id: 'u1', signal_id: 70 }]);
    expect(await actions.submitOutcome(41, 'job', 500)).toEqual({ ok: true, outcome: 'job', valueUsd: 500 });
    expect(admin.tables.holler_act_outcomes[0]).toMatchObject({ match_id: 41, outcome: 'job', value_usd: 500, answered_via: 'feed' });
    expect(await actions.submitOutcome(41, 'maybe')).toEqual({ ok: false, error: 'invalid' });
  });

  it('submitOutcome with "Got the job" and no amount returns the amount that is stored (review 2)', async () => {
    const { actions, member, admin } = await load([{ id: 41, user_id: 'u1', signal_id: 70 }]);
    admin.tables.holler_act_outcomes.push({ user_id: 'u1', match_id: 41, signal_id: 70, outcome: 'job', value_usd: 900 });
    // The member's own client reads their row (RLS select own); here both fakes share the table.
    member.tables.holler_act_outcomes = admin.tables.holler_act_outcomes;
    expect(await actions.submitOutcome(41, 'job', null)).toEqual({ ok: true, outcome: 'job', valueUsd: 900 });
    expect(await actions.submitOutcome(41, 'quote', null)).toEqual({ ok: true, outcome: 'quote', valueUsd: null });
  });

  it('switch off: submitOutcome refuses and writes nothing', async () => {
    const { actions, admin } = await load([{ id: 41, user_id: 'u1', signal_id: 70 }], {});
    expect(await actions.submitOutcome(41, 'job', 500)).toEqual({ ok: false, error: 'invalid' });
    expect(admin.writes).toHaveLength(0);
  });
});
