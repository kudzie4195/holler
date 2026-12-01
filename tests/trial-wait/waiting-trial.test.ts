/* eslint-disable @typescript-eslint/no-explicit-any */
// Round 38: the waiting trial end to end on in-memory fakes. The coverage decision is a controllable stand-in (a deploy that makes an area live
// is `live.add(zip)`); tests/trial-wait/decide.test.ts checks the real cell table.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({ live: new Set<string>() }));
vi.mock('@/lib/trial-wait/decide', () => ({
  decideWaiting: (p: { zip: string | null; categories: string[] | null }) => {
    if (!p.zip || !p.categories?.length) return { waiting: false, live: false, trade: null, verdict: null, cell: null };
    if (h.live.has(p.zip)) return { waiting: false, live: true, trade: null, verdict: null, cell: null };
    return { waiting: true, live: false, trade: p.categories[0], verdict: 'limited', cell: 'atlanta' };
  },
}));

import { DAY, adminOf, iso, newWorld, type FakeWorld } from './fake-db';
import { activateWaiting, enterWaiting, reconcileWaiting } from '@/lib/trial-wait/state';
import { isPlaceholderEnd, placeholderEnd, trialWaitingOf } from '@/lib/trial-wait/read';
import { LIVE_EMAIL_RETRY_DAYS, runWaitingTrials } from '@/lib/trial-wait/run';
import { waitingUserIds } from '@/lib/trial-wait/ids';
import { TRIAL_DAYS } from '@/lib/auth/membership';
import type { SendEmailInput, SendEmailResult } from '@/lib/email';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const SECRET = 'cron-secret-for-tests';

function seed(w: FakeWorld, id: string, over: Record<string, unknown> = {}, userOver: Record<string, unknown> = {}) {
  const created = iso(T0 - 2 * DAY);
  w.tables.holler_profiles ??= [];
  w.tables.holler_profiles.push({
    user_id: id, business_name: 'Ace Roofing', zip: '30303', city: 'Atlanta', state: 'GA', lat: 33.75, lon: -84.39, radius_mi: 25, categories: ['roofing'],
    plan: 'starter', extra_areas: [], keywords: [], subscription_status: 'trialing', stripe_subscription_id: null, plan_source: 'none',
    email_verified_at: created, language: 'en', created_at: created, trial_ends_at: iso(T0 - 2 * DAY + 30 * DAY), ...over,
  });
  w.users[id] = { email: `${id}@example.test`, app_metadata: {}, ...userOver } as any;
}

let w: FakeWorld;
let sent: SendEmailInput[];
const send = vi.fn(async (i: SendEmailInput): Promise<SendEmailResult> => (sent.push(i), { ok: true, id: 'e1' } as any));
const counts = async () => ({ days: 30, permits: 12, bids: 3, storms: 0, other: 0, total: 15, capped: false });
const track = vi.fn(async () => undefined);
const run = (now = T0, extra: Record<string, unknown> = {}) =>
  runWaitingTrials({ admin: adminOf(w), send, siteUrl: 'https://holler.test', secret: SECRET, now: new Date(now), counts, track, ...extra } as any);

beforeEach(() => {
  vi.stubEnv('HOLLER_TRIAL_WAITS_ENABLED', '1');
  w = newWorld();
  sent = [];
  send.mockClear();
  track.mockClear();
  h.live.clear();
});

describe('enterWaiting: a first sign-up for an area that is not live', () => {
  it('writes the waiting row and the placeholder end, and nothing else (no stamp, no Stripe fields)', async () => {
    seed(w, 'u1');
    expect(await enterWaiting(adminOf(w), 'u1')).toBe('waiting');
    const row = w.tables.holler_trial_waiting[0];
    expect(row).toMatchObject({ user_id: 'u1', zip: '30303', trade: 'roofing', verdict: 'limited', cell: 'atlanta', started_at: null });
    const p = w.tables.holler_profiles[0];
    expect(p.trial_ends_at).toBe(placeholderEnd(p.created_at));
    expect(isPlaceholderEnd(p.trial_ends_at, new Date(T0))).toBe(true);
    expect(p.subscription_status).toBe('trialing');
    expect(p.stripe_subscription_id).toBeNull();
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBeUndefined();
    expect(await trialWaitingOf(adminOf(w), 'u1')).toBe(true);
  });
  it('a live area does not wait: nothing is written', async () => {
    h.live.add('30303');
    seed(w, 'u1');
    expect(await enterWaiting(adminOf(w), 'u1')).toBe('not');
    expect(w.tables.holler_trial_waiting ?? []).toHaveLength(0);
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(iso(T0 + 28 * DAY));
  });
  it('a member who pays, or has a subscription, never waits', async () => {
    seed(w, 'u1', { subscription_status: 'active', stripe_subscription_id: 'sub_1' });
    seed(w, 'u2', { plan_source: 'apple' });
    expect(await enterWaiting(adminOf(w), 'u1')).toBe('not');
    expect(await enterWaiting(adminOf(w), 'u2')).toBe('not');
    expect(w.tables.holler_trial_waiting ?? []).toHaveLength(0);
  });
  it('a failed waiting-row write, or a missing table, falls back to the normal trial (never a half-waiting account)', async () => {
    seed(w, 'u1');
    w.fail.push({ table: 'holler_trial_waiting', op: 'upsert', code: '42P01' });
    expect(await enterWaiting(adminOf(w), 'u1')).toBe('not');
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(iso(T0 + 28 * DAY));
  });
  it('a failed placeholder write removes the row again', async () => {
    seed(w, 'u1', { subscription_status: 'trialing' });
    const a = adminOf(w);
    w.fail.push({ table: 'holler_profiles', op: 'update', code: 'XX000' });
    expect(await enterWaiting(a, 'u1')).toBe('not');
    expect(w.tables.holler_trial_waiting).toHaveLength(0);
  });
  it('a member whose trial already started once never waits again', async () => {
    seed(w, 'u1');
    w.tables.holler_trial_waiting = [{ user_id: 'u1', zip: '30303', trade: 'roofing', verdict: 'limited', cell: null, signed_up_at: iso(T0), started_at: iso(T0 - DAY) }];
    expect(await enterWaiting(adminOf(w), 'u1')).toBe('not');
  });
});

describe('activateWaiting: the full trial from the moment the area is live', () => {
  async function waiting(id = 'u1', over: Record<string, unknown> = {}) {
    seed(w, id, over);
    await enterWaiting(adminOf(w), id);
  }
  it('starts the full TRIAL_DAYS from now, writes the stamp, moves created_at, suppresses the lifecycle welcome, tracks trial_start', async () => {
    await waiting();
    const r = await activateWaiting(adminOf(w), 'u1', new Date(T0), { track });
    expect(r).toBe('started');
    const p = w.tables.holler_profiles[0];
    expect(p.trial_ends_at).toBe(iso(T0 + TRIAL_DAYS * DAY));
    expect(p.created_at).toBe(iso(T0));
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBe(iso(T0));
    expect(w.tables.holler_trial_waiting[0].started_at).toBe(iso(T0));
    expect(w.tables.holler_lifecycle_sends).toEqual([{ user_id: 'u1', kind: 'welcome' }]);
    expect(track).toHaveBeenCalledTimes(1);
  });
  it('a wait longer than the 60-day cap still gets the whole 30 days (not cut by the old sign-up date)', async () => {
    await waiting('u1', { created_at: iso(T0 - 200 * DAY) });
    await activateWaiting(adminOf(w), 'u1', new Date(T0), {});
    expect(Date.parse(w.tables.holler_profiles[0].trial_ends_at) - T0).toBe(TRIAL_DAYS * DAY);
  });
  it('is idempotent: the second and third call do nothing and start nothing twice', async () => {
    await waiting();
    expect(await activateWaiting(adminOf(w), 'u1', new Date(T0), { track })).toBe('started');
    const before = JSON.stringify(w.tables.holler_profiles);
    expect(await activateWaiting(adminOf(w), 'u1', new Date(T0 + DAY), { track })).toBe('already');
    expect(await activateWaiting(adminOf(w), 'u1', new Date(T0 + 2 * DAY), { track })).toBe('already');
    expect(JSON.stringify(w.tables.holler_profiles)).toBe(before);
    expect(track).toHaveBeenCalledTimes(1);
    expect(w.users.u1.app_metadata.holler_trial_started_at).toBe(iso(T0));
  });
  it('two runs at the same time start it once', async () => {
    await waiting();
    const [a, b] = await Promise.all([activateWaiting(adminOf(w), 'u1', new Date(T0), { track }), activateWaiting(adminOf(w), 'u1', new Date(T0), { track })]);
    expect([a, b].sort()).toEqual(['already', 'started']);
    expect(track).toHaveBeenCalledTimes(1);
  });
  it('a failure after the claim gives the claim back and starts nothing; the next try works', async () => {
    await waiting();
    w.authFail = true;
    expect(await activateWaiting(adminOf(w), 'u1', new Date(T0), {})).toBe('failed');
    expect(w.tables.holler_trial_waiting[0].started_at).toBeNull();
    expect(isPlaceholderEnd(w.tables.holler_profiles[0].trial_ends_at, new Date(T0))).toBe(true);
    w.authFail = false;
    expect(await activateWaiting(adminOf(w), 'u1', new Date(T0 + 1000), {})).toBe('started');
  });
  it('a member who started paying in the meantime keeps their paid row', async () => {
    await waiting();
    Object.assign(w.tables.holler_profiles[0], { subscription_status: 'active', stripe_subscription_id: 'sub_1' });
    expect(await activateWaiting(adminOf(w), 'u1', new Date(T0), {})).toBe('failed');
    expect(w.tables.holler_profiles[0].created_at).not.toBe(iso(T0));
  });
});

describe('reconcileWaiting: a waiting member changes trade or ZIP in Settings', () => {
  it('to a live area: the trial starts now', async () => {
    seed(w, 'u1');
    await enterWaiting(adminOf(w), 'u1');
    h.live.add('60601');
    w.tables.holler_profiles[0].zip = '60601';
    expect(await reconcileWaiting(adminOf(w), 'u1', new Date(T0), { track })).toBe('started');
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(iso(T0 + 30 * DAY));
  });
  it('to another area that is not live: keeps waiting and refreshes the row', async () => {
    seed(w, 'u1');
    await enterWaiting(adminOf(w), 'u1');
    w.tables.holler_profiles[0].zip = '28202';
    w.tables.holler_profiles[0].categories = ['plumbing'];
    expect(await reconcileWaiting(adminOf(w), 'u1', new Date(T0), {})).toBe('waiting');
    expect(w.tables.holler_trial_waiting[0]).toMatchObject({ zip: '28202', trade: 'plumbing' });
    expect(isPlaceholderEnd(w.tables.holler_profiles[0].trial_ends_at, new Date(T0))).toBe(true);
  });
  it('a member who is not waiting is never moved into waiting', async () => {
    seed(w, 'u1');
    expect(await reconcileWaiting(adminOf(w), 'u1', new Date(T0), {})).toBe('not_waiting');
    expect(w.tables.holler_trial_waiting ?? []).toHaveLength(0);
    expect(w.tables.holler_profiles[0].trial_ends_at).toBe(iso(T0 - 2 * DAY + 30 * DAY));
  });
});

describe('runWaitingTrials: the hourly pass', () => {
  async function waiting(id: string, over: Record<string, unknown> = {}, userOver: Record<string, unknown> = {}) {
    seed(w, id, over, userOver);
    await enterWaiting(adminOf(w), id);
  }
  it('still waiting: one welcome email with the real counts, the opt-out link and the idempotency key; a second run sends nothing', async () => {
    await waiting('u1');
    const s1: any = await run();
    expect(s1).toMatchObject({ considered: 1, welcome_sent: 1, started: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe('Not live near you yet');
    expect(sent[0].to).toBe('u1@example.test');
    expect(sent[0].text).toContain('12 building permits');
    expect(sent[0].text).toContain('3 open bids');
    expect(sent[0].text).not.toMatch(/storm report/); // a kind with 0 is left out
    expect(sent[0].headers?.['List-Unsubscribe']).toMatch(/^<https:\/\/holler\.test\//);
    expect(sent[0].idempotencyKey).toBe('trialwait:u1:welcome');
    const s2: any = await run(T0 + 3_600_000);
    expect(s2.welcome_sent).toBe(0);
    expect(sent).toHaveLength(1);
  });
  it('the Spanish member gets the Spanish email', async () => {
    await waiting('u1', { language: 'es' });
    await run();
    expect(sent[0].subject).not.toBe('Not live near you yet');
    expect(sent[0].text).toMatch(/permisos de construcci/i);
  });
  it('the area goes live: the trial starts once, the live email goes once, three more runs change nothing', async () => {
    await waiting('u1');
    await run();
    h.live.add('30303');
    const s: any = await run(T0 + 86_400_000);
    expect(s).toMatchObject({ started: 1, live_sent: 1 });
    const p = w.tables.holler_profiles[0];
    expect(p.trial_ends_at).toBe(iso(T0 + DAY + 30 * DAY));
    expect(sent.map((m) => m.idempotencyKey)).toEqual(['trialwait:u1:welcome', 'trialwait:u1:live']);
    expect(sent[1].subject).toBe('Your area is live, your free trial starts today');
    const snapshot = JSON.stringify([w.tables, w.users]);
    for (const i of [2, 3, 4]) await run(T0 + i * DAY);
    expect(JSON.stringify([w.tables, w.users])).toBe(snapshot);
    expect(sent).toHaveLength(2);
    expect(track).toHaveBeenCalledTimes(1);
  });
  it('two overlapping runs send each email once and start once', async () => {
    await waiting('u1');
    h.live.add('30303');
    await Promise.all([run(), run()]);
    expect(sent.filter((m) => m.idempotencyKey === 'trialwait:u1:live')).toHaveLength(1);
    expect(track).toHaveBeenCalledTimes(1);
  });
  it('opted out: the trial still starts, no email goes', async () => {
    await waiting('u1');
    w.tables.holler_lifecycle_sends = [{ user_id: 'u1', kind: 'optout' }];
    h.live.add('30303');
    const s: any = await run();
    expect(s).toMatchObject({ started: 1, live_sent: 0, skipped_opted_out: 1 });
    expect(sent).toHaveLength(0);
    expect(w.tables.holler_trial_waiting[0].started_at).not.toBeNull();
  });
  it('an unconfirmed address gets no email; once confirmed within the retry window the live email goes', async () => {
    await waiting('u1', { email_verified_at: null });
    h.live.add('30303');
    await run();
    expect(sent).toHaveLength(0);
    w.tables.holler_profiles[0].email_verified_at = iso(T0);
    await run(T0 + 2 * DAY);
    expect(sent.map((m) => m.idempotencyKey)).toEqual(['trialwait:u1:live']);
  });
  it('after the retry window the live email is left alone', async () => {
    await waiting('u1', { email_verified_at: null });
    h.live.add('30303');
    await run();
    w.tables.holler_profiles[0].email_verified_at = iso(T0);
    await run(T0 + (LIVE_EMAIL_RETRY_DAYS + 1) * DAY);
    expect(sent).toHaveLength(0);
  });
  it('a provider refusal gives the claim back; an ambiguous failure keeps it (at most one email)', async () => {
    await waiting('u1');
    send.mockResolvedValueOnce({ ok: false, notSent: true } as any);
    const s1: any = await run();
    expect(s1.failed).toBe(1);
    expect(w.tables.holler_trial_waiting[0].welcome_sent_at ?? null).toBeNull();
    await run(T0 + 3_600_000);
    expect(sent).toHaveLength(1);
    w.tables.holler_trial_waiting.length = 0;
    await waiting('u2');
    send.mockRejectedValue(new Error('timeout'));
    const s2: any = await run(T0 + 2 * 3_600_000);
    expect(s2.send_unknown).toBeGreaterThanOrEqual(1);
    send.mockImplementation(async (i: SendEmailInput) => (sent.push(i), { ok: true, id: 'e1' } as any));
    const before = sent.length;
    await run(T0 + 3 * 3_600_000);
    expect(sent.length).toBe(before); // claim kept: no second email
  });
  it('an account that was deleted leaves an orphan row: it is removed, nothing is sent', async () => {
    await waiting('u1');
    w.tables.holler_profiles.length = 0;
    const s: any = await run();
    expect(s.orphans_removed).toBe(1);
    expect(w.tables.holler_trial_waiting).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it('a lost placeholder is put back, never left as a 30-day end', async () => {
    await waiting('u1');
    w.tables.holler_profiles[0].trial_ends_at = iso(T0 + 28 * DAY);
    const s: any = await run();
    expect(s.placeholder_restored).toBe(1);
    expect(isPlaceholderEnd(w.tables.holler_profiles[0].trial_ends_at, new Date(T0))).toBe(true);
  });
  it('a member who started paying is left alone', async () => {
    await waiting('u1');
    Object.assign(w.tables.holler_profiles[0], { subscription_status: 'active', stripe_subscription_id: 'sub_1' });
    h.live.add('30303');
    await run();
    expect(w.tables.holler_trial_waiting[0].started_at ?? null).toBeNull();
    expect(sent).toHaveLength(0);
  });
  it('dry run changes and sends nothing and says what it would do', async () => {
    await waiting('u1');
    h.live.add('30303');
    const before = JSON.stringify(w.writes);
    const s: any = await run(T0, { dry: true });
    expect(s.would).toEqual([{ user_id: 'u1', action: 'start' }]);
    expect(JSON.stringify(w.writes)).toBe(before); // no write of any kind
    expect(sent).toHaveLength(0);
  });
  it('the table missing (migration 0044 not run) is a skip, not an error', async () => {
    w.fail.push({ table: 'holler_trial_waiting', op: 'select', code: '42P01' });
    expect(await run()).toEqual({ ok: true, skipped: 'not_migrated' });
  });
});

describe('waitingUserIds', () => {
  it('lists only members whose trial is still waiting; a missing table is nobody; another failure throws', async () => {
    w.tables.holler_trial_waiting = [
      { user_id: 'a', started_at: null },
      { user_id: 'b', started_at: iso(T0) },
    ];
    expect([...(await waitingUserIds(adminOf(w), ['a', 'b', 'c']))]).toEqual(['a']);
    w.fail.push({ table: 'holler_trial_waiting', op: 'select', code: '42P01' });
    expect((await waitingUserIds(adminOf(w), ['a'])).size).toBe(0);
    w.fail.length = 0;
    w.fail.push({ table: 'holler_trial_waiting', op: 'select', code: 'XX000' });
    await expect(waitingUserIds(adminOf(w), ['a'])).rejects.toThrow();
  });
});
