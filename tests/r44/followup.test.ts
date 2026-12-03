// Round 44: the "How did it go?" follow-up for "I'm on it" cards (lib/act/followup.ts): timing (7 days, due + 1 day), once only, the
// signed links and their confirm page (app/api/act/outcome).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { actAskDueAt, actAskNow, renderActFollowUp, runActFollowUps } from '@/lib/act/followup';
import { signActToken, verifyActToken } from '@/lib/act/token';
import { makeFake, MISSING } from './fake';

vi.mock('server-only', () => ({}));

const SECRET = 'test-secret-value';
const SITE = 'https://example.test';
const DAY = 86_400_000;
const T0 = Date.parse('2026-11-10T15:00:00Z');
const at = (days: number) => new Date(T0 + days * DAY);

const permitSig = { id: 70, source: 'socrata-austin-permits', kind: 'permit', subtype: 'permit', title: 'New construction permit in Austin', city: 'Austin', state: 'TX', occurred_at: '2026-11-08T00:00:00Z' };
const bidSig = { id: 71, source: 'bids-gwinnett', kind: 'contract', subtype: 'bid', title: 'Open bid in Gwinnett County: Roof', city: null, state: 'GA', occurred_at: '2026-11-01T00:00:00Z', dueDate: '2026-11-20', expires_at: '2026-11-20T20:00:00Z' };
const askSig = { id: 72, source: 'bluesky', kind: 'ask', title: 'Anyone know a roofer?', city: 'Marietta', state: 'GA', occurred_at: '2026-11-08T00:00:00Z' };
const profile = (user_id: string, over: Record<string, unknown> = {}) => ({ user_id, business_name: 'Acme Roofing', alert_email: true, subscription_status: 'active', trial_ends_at: null, last_notified_at: null, email_verified_at: '2026-10-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z', ...over });

function world(over: { acts?: Record<string, unknown>[]; matches?: Record<string, unknown>[]; profiles?: Record<string, unknown>[] } = {}) {
  return makeFake(
    {
      holler_matches: over.matches ?? [
        { id: 41, user_id: 'u1', status: 'saved', signal_id: 70, signal: permitSig },
        { id: 42, user_id: 'u1', status: 'saved', signal_id: 71, signal: bidSig },
        { id: 43, user_id: 'u1', status: 'new', signal_id: 70, signal: permitSig },
      ],
      holler_act_outcomes: over.acts ?? [
        { user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: new Date(T0).toISOString(), due_on: null, outcome: null, asked_at: null },
        { user_id: 'u1', match_id: 42, signal_id: 71, on_it_at: new Date(T0).toISOString(), due_on: '2026-11-20', outcome: null, asked_at: null },
      ],
      holler_profiles: over.profiles ?? [profile('u1')],
    },
    { users: { u1: 'u1@example.test', u2: 'u2@example.test' } },
  );
}
type Mail = { to: string; subject: string; html: string; text: string };
const okSend = () =>
  vi.fn(async (m: Mail) => {
    void m;
    return { ok: true as const };
  });
const run = (db: unknown, now: Date, send = okSend(), dry = false) => runActFollowUps({ db: db as never, now, dry, siteUrl: SITE, secret: SECRET, send });

describe('when the question is due', () => {
  it('permit, violation, 311, storm: 7 days after "I\'m on it"; nothing without that time', () => {
    expect(actAskDueAt(permitSig, new Date(T0).toISOString())).toBe(T0 + 7 * DAY);
    expect(actAskDueAt(permitSig, null)).toBeNull();
    expect(actAskDueAt({ source: 'socrata-austin-violations', kind: 'civic', subtype: 'violation', title: 'Code violation' }, new Date(T0).toISOString())).toBe(T0 + 7 * DAY);
    expect(actAskDueAt({ source: 'spc', kind: 'report', title: 'Hail report' }, new Date(T0).toISOString())).toBe(T0 + 7 * DAY);
  });
  it('bids: 00:00 UTC the day after the due date, with or without an "I\'m on it" time', () => {
    expect(actAskDueAt(bidSig, null)).toBe(Date.parse('2026-11-21T00:00:00Z'));
    expect(actAskDueAt(bidSig, new Date(T0).toISOString())).toBe(Date.parse('2026-11-21T00:00:00Z'));
  });
  it('cards with no next step (people asking) are never asked', () => {
    expect(actAskDueAt(askSig, new Date(T0).toISOString())).toBeNull();
  });
  it('the window closes 30 days after the due time', () => {
    const due = T0 + 7 * DAY;
    expect(actAskNow(due, new Date(due - 1))).toBe(false);
    expect(actAskNow(due, new Date(due))).toBe(true);
    expect(actAskNow(due, new Date(due + 30 * DAY))).toBe(true);
    expect(actAskNow(due, new Date(due + 30 * DAY + 1))).toBe(false);
    expect(actAskNow(null, new Date(due))).toBe(false);
  });
});

describe('runActFollowUps', () => {
  it('day 6: nothing; day 7: the permit only (the bid is due the day after its due date)', async () => {
    const db = world();
    const send = okSend();
    expect((await run(db, at(6.9), send)).emailed).toBe(0);
    const c = await run(db, at(7), send);
    expect(c).toMatchObject({ candidates: 1, emailed: 1, emailed_cards: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.subject).toBe('How did it go?');
    expect(mail.text.match(/\/api\/act\/outcome\?t=/g)).toHaveLength(3);
    expect(mail.text).toMatch(/Got the job: https:\/\/example\.test\/api\/act\/outcome\?t=[^&\s]+&a=job/);
    expect(mail.text).toMatch(/Sent a quote: .*&a=quote/);
    expect(mail.text).toMatch(/No luck: .*&a=no_luck/);
    expect(db.tables.holler_act_outcomes.find((r: { match_id: number }) => r.match_id === 41).asked_at).toBe(at(7).toISOString());
  });

  it('asks each card once: a second run the same week or a month later sends nothing for it', async () => {
    const db = world();
    const send = okSend();
    await run(db, at(7), send);
    await run(db, at(7.5), send);
    await run(db, at(20), send);
    const permitMails = send.mock.calls.filter((c) => c[0].text.includes('New construction permit in Austin'));
    expect(permitMails).toHaveLength(1);
  });

  it('the bid: asked the day after its due day (due_on), not on it; a card saved before the switch (no row) is never asked', async () => {
    const db = world({ acts: [{ user_id: 'u1', match_id: 42, signal_id: 71, on_it_at: '2026-11-01T00:00:00Z', due_on: '2026-11-20', outcome: null, asked_at: null }] });
    const send = okSend();
    expect((await run(db, new Date('2026-11-20T23:00:00Z'), send)).emailed).toBe(0);
    const c = await run(db, new Date('2026-11-21T00:00:00Z'), send);
    expect(c.emailed_cards).toBe(1);
    expect(send.mock.calls[0][0].text).toContain('Bid was due Nov 20, 2026');
    expect(db.tables.holler_act_outcomes[0].asked_at).toBe('2026-11-21T00:00:00.000Z');
    const none = world({ acts: [] });
    expect((await run(none, new Date('2026-11-21T00:00:00Z'))).candidates).toBe(0);
    expect(none.writes).toHaveLength(0);
  });

  it('review P1-3: thousands of older rows never starve a card that is due now', async () => {
    const acts: Record<string, unknown>[] = [];
    const matches: Record<string, unknown>[] = [];
    // 2,500 rows On it 60 days ago (outside the window), 2,500 already asked, 2,500 answered: all still saved, all older than the new card.
    for (let i = 0; i < 7500; i++) {
      const id = 10_000 + i;
      acts.push({ user_id: `old${i % 50}`, match_id: id, signal_id: 70, on_it_at: new Date(T0 - 60 * DAY).toISOString(), due_on: null, outcome: i >= 5000 ? 'quote' : null, asked_at: i >= 2500 && i < 5000 ? new Date(T0 - 40 * DAY).toISOString() : null });
      matches.push({ id, user_id: `old${i % 50}`, status: 'saved', signal_id: 70, signal: permitSig });
    }
    acts.push({ user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: new Date(T0).toISOString(), due_on: null, outcome: null, asked_at: null });
    matches.push({ id: 41, user_id: 'u1', status: 'saved', signal_id: 70, signal: permitSig });
    const db = world({ acts, matches });
    const send = okSend();
    const c = await run(db, at(7), send);
    expect(c).toMatchObject({ candidates: 1, emailed: 1, emailed_cards: 1 });
    expect(send.mock.calls[0][0].to).toBe('u1@example.test');
    // The candidate reads filter in the database: never asked, never answered, inside the window.
    const reads = db.reads.filter((r: string) => r.startsWith('holler_act_outcomes | user_id, match_id'));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const r of reads) expect(r).toMatch(/outcome is null asked_at is null/);
  });

  it('a card already asked never takes one of the 5 places (kills dropping the asked_at filter)', async () => {
    const acts: Record<string, unknown>[] = [];
    const matches: Record<string, unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      // Asked 10 days ago (outside the 7-day gap), still unanswered, inside the window and due earlier than the new card.
      acts.push({ user_id: 'u1', match_id: 100 + i, signal_id: 70, on_it_at: new Date(T0 - 13 * DAY).toISOString(), due_on: null, outcome: null, asked_at: at(-3).toISOString() });
      matches.push({ id: 100 + i, user_id: 'u1', status: 'saved', signal_id: 70, signal: { ...permitSig, title: `Old permit ${i}` } });
    }
    acts.push({ user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: new Date(T0).toISOString(), due_on: null, outcome: null, asked_at: null });
    matches.push({ id: 41, user_id: 'u1', status: 'saved', signal_id: 70, signal: permitSig });
    const send = okSend();
    const c = await run(world({ acts, matches }), at(7), send);
    expect(c.emailed_cards).toBe(1);
    expect(send.mock.calls[0][0].text).toContain('New construction permit in Austin');
    expect(send.mock.calls[0][0].text).not.toContain('Old permit');
  });

  it('the claim guard: a card asked or answered by another run between the read and the claim is not emailed again', async () => {
    for (const late of [{ asked_at: at(6.99).toISOString() }, { outcome: 'job', answered_at: at(6.99).toISOString() }]) {
      const db = world({ acts: [{ user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: new Date(T0).toISOString(), due_on: null, outcome: null, asked_at: null }] });
      // Another run (or the member on the card) writes right after this run's candidate read.
      const from = db.from.bind(db);
      let reads = 0;
      db.from = (t: string) => {
        const q = from(t);
        if (t !== 'holler_matches') return q;
        if (reads++ === 0) Object.assign(db.tables.holler_act_outcomes[0], late);
        return q;
      };
      const send = okSend();
      const c = await run(db, at(7), send);
      expect(send).not.toHaveBeenCalled();
      expect(c.emailed).toBe(0);
    }
  });

  it('never asks an answered card, a card no longer On it, or a member who cannot be emailed', async () => {
    expect((await run(world({ acts: [{ user_id: 'u1', match_id: 41, signal_id: 70, on_it_at: new Date(T0).toISOString(), outcome: 'quote' }] }), at(8))).candidates).toBe(0);
    expect((await run(world({ matches: [{ id: 41, user_id: 'u1', status: 'done', signal_id: 70, signal: permitSig }] }), at(8))).candidates).toBe(0);
    const off = world({ profiles: [profile('u1', { alert_email: false })] });
    const send = okSend();
    const c = await run(off, at(8), send);
    expect(c).toMatchObject({ candidates: 1, skipped_ineligible: 1, emailed: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(off.tables.holler_act_outcomes[0].asked_at).toBeNull();
  });

  it('a failed send releases the claim so the next run tries again', async () => {
    const db = world();
    const bad = vi.fn(async () => ({ ok: false as const, error: 'x' }));
    expect((await runActFollowUps({ db, now: at(7), dry: false, siteUrl: SITE, secret: SECRET, send: bad })).send_failed).toBe(1);
    expect(db.tables.holler_act_outcomes[0].asked_at).toBeNull();
    const send = okSend();
    expect((await run(db, at(8), send)).emailed).toBe(1);
  });

  it('dry: counts, writes and sends nothing', async () => {
    const db = world();
    const send = okSend();
    const c = await run(db, at(7), send, true);
    expect(c).toMatchObject({ dry: true, emailed: 1, emailed_cards: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(db.writes).toHaveLength(0);
  });

  it('before migration 0046: not_ready, nothing sent', async () => {
    const db = makeFake({ holler_matches: [{ id: 41, user_id: 'u1', status: 'saved', signal_id: 70, signal: permitSig }] }, { fail: { holler_act_outcomes: MISSING } });
    const send = okSend();
    expect((await run(db, at(8), send)).error).toBe('not_ready');
    expect(send).not.toHaveBeenCalled();
  });

  it('Spanish email: same links, Spanish words, no em dash', () => {
    const r = renderActFollowUp({ businessName: 'Techos Acme', items: [{ title: 'New construction permit in Austin', kind: 'permit', place: 'Austin, TX', occurredAt: '2026-11-08T00:00:00Z', links: { job: 'https://x/j', quote: 'https://x/q', no_luck: 'https://x/n' } }], unsubscribeUrl: 'https://x/u', now: at(7), lang: 'es' });
    expect(r.subject).toBe('¿Cómo le fue?');
    expect(r.text).toContain('Conseguí el trabajo: https://x/j');
    expect(r.text).toContain('Envié un presupuesto: https://x/q');
    expect(r.text).toContain('No resultó: https://x/n');
    expect(r.html + r.text).not.toContain('—');
  });
});

describe('signed links', () => {
  it('bind one member, one match and one answer; expire after 30 days', () => {
    const now = T0;
    const tok = signActToken('job', 'u1', 41, SECRET, now);
    expect(verifyActToken(tok, 'job', SECRET, now)).toEqual({ userId: 'u1', matchId: 41 });
    expect(verifyActToken(tok, 'quote', SECRET, now)).toBeNull();
    expect(verifyActToken(tok, 'job', 'other-secret', now)).toBeNull();
    expect(verifyActToken(tok, 'job', SECRET, now + 31 * DAY)).toBeNull();
  });
});

describe('the answer page (app/api/act/outcome)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('@/lib/supabase/admin');
    vi.resetModules();
  });
  async function route(env: Record<string, string>, db: unknown) {
    vi.resetModules();
    vi.stubEnv('CRON_SECRET', SECRET);
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => db }));
    return import('@/app/api/act/outcome/route');
  }
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };

  it('GET shows a confirm page and writes nothing; POST saves once; a second POST is "already"', async () => {
    const db = makeFake({ holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 70, outcome: null }], holler_signal_feedback: [] });
    const { GET, POST } = await route({ HOLLER_ACT_ON_CARD: '1' }, db);
    const tok = signActToken('quote', 'u1', 41, SECRET, Date.now());
    const g = await GET(new Request(`${SITE}/api/act/outcome?t=${encodeURIComponent(tok)}&a=quote`));
    const html = await g.text();
    expect(g.status).toBe(200);
    expect(html).toContain('You chose &quot;Sent a quote&quot;');
    expect(html).toContain('method="POST"');
    expect(db.writes).toHaveLength(0);
    const p = await POST(new Request(`${SITE}/api/act/outcome`, { method: 'POST', body: form({ t: tok, a: 'quote' }) }));
    expect(await p.text()).toContain('Thanks, saved');
    expect(db.tables.holler_act_outcomes[0]).toMatchObject({ outcome: 'quote', answered_via: 'email' });
    const again = await POST(new Request(`${SITE}/api/act/outcome`, { method: 'POST', body: form({ t: signActToken('job', 'u1', 41, SECRET, Date.now()), a: 'job' }) }));
    expect(await again.text()).toContain('Already answered');
    expect(db.tables.holler_act_outcomes[0].outcome).toBe('quote');
  });

  it('a token for another answer, a forged token or another member: refused', async () => {
    const db = makeFake({ holler_act_outcomes: [{ user_id: 'u1', match_id: 41, signal_id: 70, outcome: null }] });
    const { POST } = await route({ HOLLER_ACT_ON_CARD: '1' }, db);
    const tok = signActToken('quote', 'u1', 41, SECRET, Date.now());
    expect((await POST(new Request(`${SITE}/api/act/outcome`, { method: 'POST', body: form({ t: tok, a: 'job' }) }))).status).toBe(400);
    expect((await POST(new Request(`${SITE}/api/act/outcome`, { method: 'POST', body: form({ t: `${tok}x`, a: 'quote' }) }))).status).toBe(400);
    const other = signActToken('quote', 'u2', 41, SECRET, Date.now());
    expect((await POST(new Request(`${SITE}/api/act/outcome`, { method: 'POST', body: form({ t: other, a: 'quote' }) }))).status).toBe(400);
    expect(db.tables.holler_act_outcomes[0].outcome).toBeNull();
  });

  it('switch off: 404 and nothing read', async () => {
    const db = makeFake({});
    const { GET, POST } = await route({}, db);
    expect((await GET(new Request(`${SITE}/api/act/outcome?t=x&a=job`))).status).toBe(404);
    expect((await POST(new Request(`${SITE}/api/act/outcome`, { method: 'POST', body: form({ t: 'x', a: 'job' }) }))).status).toBe(404);
  });
});
