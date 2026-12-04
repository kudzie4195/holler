// Round 47 review fixes (P1-1 and the P2s), against the in-memory database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmRequest, createRequest, replyStates, replyToRequest, type RequestDeps } from '@/lib/requests/service';
import { closeNoMatch, inviteBusiness, inviteEmailHash, markHandled } from '@/lib/requests/owner';
import { loadInvite, replyViaInvite } from '@/lib/requests/invite-reply';
import { runRoutedExpiry } from '@/lib/requests/routed-expiry';
import { runRequestPurge } from '@/lib/requests/purge-run';
import { loadStatus } from '@/lib/requests/status';
import { linkToken } from '@/lib/requests/tokens';
import { RESIDENT, SECRET, SITE, T0, VALID, harness, tokenIn, type Harness } from '../requests/helpers';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidateTag: () => {} }));

const DAY = 86_400_000;
let logs: string[];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
});
afterEach(() => vi.restoreAllMocks());

function on(h: Harness, over: Partial<RequestDeps> = {}): RequestDeps {
  Object.assign(h.deps, { v2: true, routing: true, invites: true, ...over });
  return h.deps;
}

async function queued(profiles: unknown[] = []) {
  const h = harness({ holler_profiles: profiles as never[] });
  on(h);
  await createRequest(h.deps, VALID, '203.0.113.9');
  await confirmRequest(h.deps, tokenIn(h.sent[0].text, '/request/confirm'));
  const row = h.db.rows('holler_requests')[0];
  return { h, row };
}

const routed = (h: Harness, at: Date) => ({ db: h.deps.db, send: h.deps.send, siteUrl: SITE, now: () => at });
const AFTER = new Date(T0.getTime() + 15 * DAY);

describe('P1-1: every routed request with no reply ends with the honest email, then the wipe', () => {
  it('untouched in the queue: emailed once at expiry, then closed and wiped', async () => {
    const { h, row } = await queued();
    expect(row.route_state).toBe('queued');
    expect(await runRoutedExpiry(routed(h, new Date(T0.getTime() + 13 * DAY)))).toMatchObject({ notified: 0 });
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 1, failed: 0 });
    expect(h.sent[before]).toMatchObject({ to: RESIDENT, subject: 'No business found for your request on Holler' });
    expect(row).toMatchObject({ status: 'closed', email: null, description: null, public_summary: null, route_state: 'no_match' });
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + DAY)))).toMatchObject({ notified: 0 });
    expect(h.sent.length).toBe(before + 1);
  });

  it('marked handled: emailed at expiry too', async () => {
    const { h, row } = await queued();
    await markHandled(h.deps, row.id, 'Called two roofers, no luck.');
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 1 });
    expect(h.sent[before].to).toBe(RESIDENT);
    expect(row).toMatchObject({ status: 'closed', email: null, route_state: 'no_match', route_note: 'Called two roofers, no luck.' });
  });

  it('invites sent, nobody answered: emailed at expiry, and the invite rows go with the wiped request', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    expect(h.db.rows('holler_request_invites')).toHaveLength(1);
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 1, invitesPurged: 1 });
    expect(h.sent[before].to).toBe(RESIDENT);
    expect(h.db.rows('holler_request_invites')).toHaveLength(0);
  });

  it('a request that got a reply is not emailed (the resident heard from a business)', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    const token = h.sent[h.sent.length - 1].text.match(/\/request\/invite\?token=([A-Za-z0-9_-]{43})/)![1];
    expect((await replyViaInvite(h.deps, { token, email: 'office@peach.test', message: 'We can look at the roof Thursday morning.' }, '1.2.3.4')).code).toBe('sent');
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 0, answered: 1 });
    expect(h.sent.length).toBe(before);
  });

  it('a failed send is logged, not retried, and the address is still wiped on schedule by the 30-day purge', async () => {
    const { h, row } = await queued();
    h.setSend(() => false);
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 0, failed: 1 });
    expect(logs.join('\n')).toContain('no-match email not sent');
    expect(logs.join('\n')).not.toContain(RESIDENT);
    expect(row.email).toBe(RESIDENT);
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + DAY)))).toMatchObject({ failed: 0, notified: 0 });
    const { purgeEndedRequests } = await import('@/lib/requests/service');
    await purgeEndedRequests(h.deps.db, new Date(T0.getTime() + 46 * DAY));
    expect(row.email).toBeNull();
  });

  it('runs from the scan cron purge only while a request switch is on', async () => {
    const { h, row } = await queued();
    h.setNow(AFTER);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AFTER);
    try {
      const off = await runRequestPurge(h.deps.db, 8000);
      expect(off).not.toHaveProperty('routed');
      expect(row.email).toBe(RESIDENT);
      const onRes = await runRequestPurge(h.deps.db, 8000, routed(h, AFTER));
      expect(onRes.routed).toMatchObject({ notified: 1 });
      expect(row.email).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a request closed as no match by the owner is never emailed again at expiry', async () => {
    const { h, row } = await queued();
    await closeNoMatch(h.deps, row.id);
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 0 });
    expect(h.sent.length).toBe(before);
  });
});

describe('P2-2: close as no match is one atomic claim', () => {
  it('two clicks at once send one email', async () => {
    const { h, row } = await queued();
    const before = h.sent.length;
    const [a, b] = await Promise.all([closeNoMatch(h.deps, row.id), closeNoMatch(h.deps, row.id)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(h.sent.length).toBe(before + 1);
    expect(row.route_state).toBe('no_match');
  });

  it('a request the resident already closed: no email, and the owner is told so', async () => {
    const { h, row } = await queued();
    const { closeRequest } = await import('@/lib/requests/service');
    await closeRequest(h.deps, linkToken('close', row.id, SECRET));
    const before = h.sent.length;
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: true, message: expect.stringContaining('No email sent') });
    expect(h.sent.length).toBe(before);
  });

  it('a failed close after the email: the owner is told the email went, and it is never sent again', async () => {
    const { h, row } = await queued();
    const before = h.sent.length;
    // The claim (the first update of holler_requests) goes through; every later update of that table fails (the close).
    let updates = 0;
    const orig = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const builder = orig(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (t === 'holler_requests') {
        const u = builder.update.bind(builder);
        builder.update = (...a: unknown[]) => {
          updates += 1;
          if (updates >= 2) h.db.failOn['holler_requests.update'] = 'boom';
          return u(...a);
        };
      }
      return builder;
    }) as never;
    const res = await closeNoMatch(h.deps, row.id);
    delete h.db.failOn['holler_requests.update'];
    expect(h.sent.length).toBe(before + 1);
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('Email sent to the resident') });
    expect(row.route_state).toBe('closing');
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: false });
    expect(h.sent.length).toBe(before + 1);
  });
});

describe('P2-1, P2-4, P2-5, P2-7: invites', () => {
  it('an invite reply is refused when 5 member replies exist (database guard and app check)', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    const token = h.sent[h.sent.length - 1].text.match(/\/request\/invite\?token=([A-Za-z0-9_-]{43})/)![1];
    for (let i = 0; i < 5; i++) h.db.rows('holler_request_replies').push({ id: 900 + i, request_id: row.id, user_id: `m${i}`, created_at: T0.toISOString() });
    const before = h.sent.length;
    expect((await replyViaInvite(h.deps, { token, email: 'office@peach.test', message: 'We can look at the roof Thursday morning.' }, '1.2.3.4')).code).toBe('full');
    expect(h.sent.length).toBe(before);
    expect(h.db.rows('holler_request_invites')[0].replied_at ?? null).toBeNull();
  });

  it('the database guard alone refuses a 6th reply (the app check raced past)', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    const inv = h.db.rows('holler_request_invites')[0];
    for (let i = 0; i < 5; i++) h.db.rows('holler_request_replies').push({ id: 900 + i, request_id: row.id, user_id: `m${i}`, created_at: T0.toISOString() });
    const { error } = await h.deps.db.from('holler_request_invites').update({ replied_at: T0.toISOString() }).eq('id', inv.id).is('replied_at', null).select('id');
    expect(error?.message).toBe('holler_request_reply_cap');
  });

  it('a member reply counts invite replies whenever a round 47 switch is on, even with invites turned off again', async () => {
    const h = harness();
    on(h, { invites: false, routing: false });
    await createRequest(h.deps, VALID, '203.0.113.9');
    await confirmRequest(h.deps, tokenIn(h.sent[0].text, '/request/confirm'));
    const row = h.db.rows('holler_requests')[0];
    for (let i = 0; i < 5; i++) h.db.rows('holler_request_invites').push({ id: 50 + i, request_id: row.id, email_hash: 'a'.repeat(64), replied_at: T0.toISOString() });
    const match = h.db.rows('holler_matches').find((m) => m.user_id === 'u-near')!;
    const res = await replyToRequest(h.deps, {
      user: { id: 'u-near', email: 'biz@near.test' },
      profile: { business_name: 'Near Roofing LLC', city: 'Atlanta', state: 'GA', email_verified_at: '2026-11-01T00:00:00Z', subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z' },
      matchId: match.id,
      message: 'We can come by Tuesday to take a look at the roof.',
    });
    expect(res.code).toBe('full');
    // The feed shows "full" too (only when asked to count invites; off it is exactly as before).
    expect(await replyStates(h.deps.db, 'u-near', [match.id], T0, { invites: true })).toEqual({ [match.id]: 'full' });
    expect(await replyStates(h.deps.db, 'u-near', [match.id], T0)).toEqual({ [match.id]: 'open' });
  });

  it('the replier cannot rename the business; the resident sees the owner-entered name and that it was invited', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: 'Decatur, GA', lang: 'en', confirmed: true });
    const invite = h.sent[h.sent.length - 1];
    expect(invite.text).toContain('You got this because a resident near you asked for Roofing.');
    expect(invite.text).not.toMatch(/permit records/i);
    expect(invite.headers).toMatchObject({ 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    const token = invite.text.match(/\/request\/invite\?token=([A-Za-z0-9_-]{43})/)![1];
    expect(await loadInvite(h.deps.db, token, T0)).toMatchObject({ businessName: 'Peach Roofing LLC' });
    const input = { token, name: 'Holler Support', email: 'office@peach.test', message: 'We can look at the roof Thursday morning.' } as never;
    expect((await replyViaInvite(h.deps, input, '1.2.3.4')).code).toBe('sent');
    const relay = h.sent[h.sent.length - 1];
    expect(relay.subject).toBe('Peach Roofing LLC replied to your request on Holler');
    expect(relay.text).toContain('Holler invited this business to answer your request by email. It is not a Holler member.');
    expect(relay.text).not.toContain('Holler Support');
    expect(relay.replyTo).toBe('office@peach.test');
    expect(await loadStatus(h.deps.db, linkToken('status', row.id, SECRET), SECRET, T0)).toMatchObject({ replies: [{ name: 'Peach Roofing LLC' }] });
  });

  it('the address hash is keyed with the server secret', () => {
    expect(inviteEmailHash('Office@Peach.test', SECRET)).toBe(inviteEmailHash('office@peach.test ', SECRET));
    expect(inviteEmailHash('office@peach.test', SECRET)).not.toBe(inviteEmailHash('office@peach.test', 'another-secret'));
    expect(inviteEmailHash('office@peach.test', SECRET)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('P2-9: one-click opt-out takes the token from the link', () => {
  it('POST with the token only in the query string records the opt-out', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    const link = h.sent[h.sent.length - 1].headers!['List-Unsubscribe'].slice(1, -1);
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => h.deps.db }));
    try {
      const { POST } = await import('@/app/request/optout/route');
      const res = await POST(new Request(link, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' }));
      expect(res.status).toBe(200);
      expect(h.db.rows('holler_request_optouts')).toEqual([expect.objectContaining({ email_hash: inviteEmailHash('office@peach.test', SECRET) })]);
    } finally {
      vi.doUnmock('@/lib/supabase/admin');
    }
  });
});
