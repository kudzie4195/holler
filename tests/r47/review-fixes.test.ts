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

const OPT = 'optout-secret-for-tests-0123456789abcdef';
vi.mock('next/cache', () => ({ revalidateTag: () => {} }));

const DAY = 86_400_000;
let logs: string[];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
});
afterEach(() => vi.restoreAllMocks());

function on(h: Harness, over: Partial<RequestDeps> = {}): RequestDeps {
  Object.assign(h.deps, { v2: true, routing: true, invites: true, optoutSecret: OPT, ...over });
  return h.deps;
}

async function queued(profiles: unknown[] = []) {
  const h = harness({ holler_profiles: profiles as never[] });
  on(h);
  await createRequest(h.deps, VALID, '203.0.113.9');
  await confirmRequest(h.deps, tokenIn(h.sent[0].text, '/request/confirm'));
  const row = h.db.rows('holler_requests')[0];
  row.route_notify_attempts = 0; // the column's database default (migration 0047)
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
    expect(h.sent[before]).toMatchObject({ to: RESIDENT, subject: 'Your request on Holler ran out without a reply' });
    expect(h.sent[before].text).toContain('Your request for Roofing in Atlanta, GA ran out after 14 days without a reply from a business.');
    expect(h.sent[before].text).not.toContain('We looked');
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

  it('a failed send is tried once more on the next run, then never again; the address is still wiped on schedule', async () => {
    const { h, row } = await queued();
    h.setSend(() => false);
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 0, failed: 1 });
    expect(logs.join('\n')).toContain('tried again on the next run');
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + DAY)))).toMatchObject({ failed: 1 });
    expect(logs.join('\n')).toContain('not sent twice');
    expect(logs.join('\n')).not.toContain(RESIDENT);
    expect(row).toMatchObject({ email: RESIDENT, route_notify_attempts: 2 });
    h.setSend(() => true);
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + 2 * DAY)))).toMatchObject({ failed: 0, notified: 0 });
    expect(h.sent.length).toBe(before);
    const { purgeEndedRequests } = await import('@/lib/requests/service');
    await purgeEndedRequests(h.deps.db, new Date(T0.getTime() + 46 * DAY));
    expect(row.email).toBeNull();
  });

  it('a retry that works on the next run sends the email and wipes', async () => {
    const { h, row } = await queued();
    h.setSend(() => false);
    await runRoutedExpiry(routed(h, AFTER));
    h.setSend(() => true);
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + DAY)))).toMatchObject({ notified: 1 });
    expect(row).toMatchObject({ status: 'closed', email: null });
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
    expect(inviteEmailHash('Office@Peach.test', OPT)).toBe(inviteEmailHash('office@peach.test ', OPT));
    expect(inviteEmailHash('office@peach.test', OPT)).not.toBe(inviteEmailHash('office@peach.test', SECRET));
    expect(inviteEmailHash('office@peach.test', OPT)).toMatch(/^[0-9a-f]{64}$/);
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
      expect(h.db.rows('holler_request_optouts')).toEqual([expect.objectContaining({ email_hash: inviteEmailHash('office@peach.test', OPT) })]);
    } finally {
      vi.doUnmock('@/lib/supabase/admin');
    }
  });
});

describe('Delta 1: the expiry step is bounded, claims late and races safely', () => {
  async function many(n: number) {
    const { h, row } = await queued();
    // n more routed requests that ran out, copies of the first with their own ids.
    for (let i = 1; i < n; i++) h.db.rows('holler_requests').push({ ...row, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, public_id: `req_${String(i).padStart(20, '0')}`, confirm_token_hash: `c${i}`, close_token_hash: `x${i}`, remove_token_hash: `r${i}` });
    return { h, row };
  }

  it('at most `batch` per run; the rest go to the next run', async () => {
    const { h } = await many(13);
    const first = await runRoutedExpiry(routed(h, AFTER), { batch: 10 });
    expect(first).toMatchObject({ notified: 10, more: true });
    const second = await runRoutedExpiry(routed(h, AFTER), { batch: 10 });
    expect(second).toMatchObject({ notified: 3, more: false });
    expect(h.db.rows('holler_requests').every((r) => r.email === null)).toBe(true);
  });

  it('stops starting new requests at its deadline, and claims nothing it did not start', async () => {
    const { h } = await many(5);
    let t = 0;
    const res = await runRoutedExpiry(routed(h, AFTER), { deadlineMs: 2, tick: () => t++ });
    expect(res.notified).toBeLessThan(5);
    expect(res.more).toBe(true);
    const claimedUnsent = h.db.rows('holler_requests').filter((r) => r.route_notify_attempts > 0 && r.email !== null);
    expect(claimedUnsent).toHaveLength(0);
  });

  it('a send that hangs is cut off, treated as unknown (it may have gone out): settled, never retried, logged', async () => {
    const { h, row } = await queued();
    const slow = { ...routed(h, AFTER), send: () => new Promise<boolean>(() => {}) };
    expect(await runRoutedExpiry(slow, { sendTimeoutMs: 5 })).toMatchObject({ notified: 0, failed: 1 });
    expect(row.email).toBe(RESIDENT);
    expect(row.route_notified_at).toBe(AFTER.toISOString());
    expect(logs.join('\n')).toContain('timed out; not retried');
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + DAY)))).toMatchObject({ notified: 0, failed: 0 });
    expect(h.sent.length).toBe(before);
  });

  it('D2-P2-1: the email went out but the wipe write failed: settled on its own, never sent again', async () => {
    const { h, row } = await queued();
    let updates = 0;
    const orig = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const b = orig(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (t === 'holler_requests') {
        const u = b.update.bind(b);
        b.update = (patch: unknown) => {
          updates += 1;
          // 1: the claim, 2: the wipe (fails), 3: the stamp alone.
          if (updates === 2) h.db.failOn['holler_requests.update'] = 'boom';
          else delete h.db.failOn['holler_requests.update'];
          return u(patch);
        };
      }
      return b;
    }) as never;
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 1 });
    h.db.from = orig as never;
    delete h.db.failOn['holler_requests.update'];
    expect(row).toMatchObject({ email: RESIDENT, route_notified_at: AFTER.toISOString() });
    expect(await runRoutedExpiry(routed(h, new Date(AFTER.getTime() + DAY)))).toMatchObject({ notified: 0 });
    expect(h.sent.length).toBe(before + 1);
  });

  it('a run killed between the claim and the send leaves a request the next run sends to', async () => {
    const { h, row } = await queued();
    row.route_notify_attempts = 1; // claimed by a run that died before sending
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 1 });
    expect(row.email).toBeNull();
  });

  it('E1: two runs at once send one email', async () => {
    const { h } = await queued();
    const before = h.sent.length;
    const [a, b] = await Promise.all([runRoutedExpiry(routed(h, AFTER)), runRoutedExpiry(routed(h, AFTER))]);
    expect(a.notified + b.notified).toBe(1);
    expect(h.sent.length).toBe(before + 1);
  });

  it('E5: a "closing" request is never emailed by the expiry step; a stale one is closed and wiped without a second email', async () => {
    const { h, row } = await queued();
    row.route_state = 'closing';
    row.route_done_at = new Date(AFTER.getTime() - 60_000).toISOString();
    const before = h.sent.length;
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 0, closesRetried: 0 });
    row.route_done_at = new Date(AFTER.getTime() - 11 * 60_000).toISOString();
    expect(await runRoutedExpiry(routed(h, AFTER))).toMatchObject({ notified: 0, closesRetried: 1 });
    expect(h.sent.length).toBe(before);
    expect(row).toMatchObject({ status: 'closed', email: null, route_state: 'no_match' });
  });

  it('claim race: a close that lands between the read and the claim wins (no email to a deleted or closing request)', async () => {
    for (const lands of ['resident', 'owner'] as const) {
      const { h, row } = await queued();
      const orig = h.db.from.bind(h.db);
      let fired = false;
      h.db.from = ((t: string) => {
        // The first read of the replies table comes right after the candidate read: the close lands there.
        if (t === 'holler_request_replies' && !fired) {
          fired = true;
          if (lands === 'resident') Object.assign(row, { status: 'closed', email: null });
          else Object.assign(row, { route_state: 'closing' });
        }
        return orig(t);
      }) as never;
      const before = h.sent.length;
      expect(await runRoutedExpiry(routed(h, AFTER)), lands).toMatchObject({ notified: 0 });
      expect(h.sent.length, lands).toBe(before);
    }
  });

  it('close as no match refuses a request the expiry step already settled', async () => {
    const { h, row } = await queued();
    row.route_notified_at = AFTER.toISOString();
    const before = h.sent.length;
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: false });
    expect(h.sent.length).toBe(before);
  });

  it('E9: the invite purge never touches the invites of a live request', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    expect(await runRoutedExpiry(routed(h, new Date(T0.getTime() + 2 * DAY)))).toMatchObject({ invitesPurged: 0 });
    expect(h.db.rows('holler_request_invites')).toHaveLength(1);
    row.purged_at = T0.toISOString();
    expect(await runRoutedExpiry(routed(h, new Date(T0.getTime() + 2 * DAY)))).toMatchObject({ invitesPurged: 1 });
  });

  it('invites refuse to send without HOLLER_OPTOUT_SECRET', async () => {
    const { h, row } = await queued();
    h.deps.optoutSecret = undefined;
    const before = h.sent.length;
    expect(await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true })).toMatchObject({ ok: false, error: expect.stringContaining('HOLLER_OPTOUT_SECRET') });
    expect(h.sent.length).toBe(before);
  });

  it('the ran-out email has an honest Spanish twin', async () => {
    const { renderRanOut } = await import('@/lib/email/request-emails-v2');
    const m = renderRanOut({ lang: 'es', tradeLabel: 'Techos', place: 'Atlanta, GA', openDays: 14, requestUrl: 'https://x/es/request' });
    expect(m.text).toContain('Su solicitud de Techos en Atlanta, GA venció después de 14 días sin respuesta de ningún negocio.');
    expect(m.text).not.toMatch(/Buscamos/);
  });
});

describe('Delta 2', () => {
  it('D2-P2-2: close as no match is refused once the request ran out, or once expiry tried it', async () => {
    const { h, row } = await queued();
    h.setNow(AFTER);
    const before = h.sent.length;
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: false, error: expect.stringContaining('already ran out') });
    h.setNow(T0);
    row.route_notify_attempts = 1;
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: false, error: expect.stringContaining('already ran out') });
    expect(h.sent.length).toBe(before);
    expect(row.route_state).toBe('queued');
  });

  it('L3: a failed close leaves a stamped "closing" claim that the cron cleans up after 10 minutes, without a second email', async () => {
    const { h, row } = await queued();
    let updates = 0;
    const orig = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const b = orig(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (t === 'holler_requests') {
        const u = b.update.bind(b);
        b.update = (patch: unknown) => {
          updates += 1;
          if (updates >= 2) h.db.failOn['holler_requests.update'] = 'boom';
          return u(patch);
        };
      }
      return b;
    }) as never;
    await closeNoMatch(h.deps, row.id);
    h.db.from = orig as never;
    delete h.db.failOn['holler_requests.update'];
    expect(row.route_state).toBe('closing');
    expect(row.route_done_at).toBe(T0.toISOString());
    const sent = h.sent.length;
    expect(await runRoutedExpiry(routed(h, new Date(T0.getTime() + 5 * 60_000)))).toMatchObject({ closesRetried: 0 });
    expect(await runRoutedExpiry(routed(h, new Date(T0.getTime() + 11 * 60_000)))).toMatchObject({ closesRetried: 1 });
    expect(row).toMatchObject({ status: 'closed', email: null, route_state: 'no_match' });
    expect(h.sent.length).toBe(sent);
  });

  it('D2-P2-4: a failed send whose requeue also fails is logged and the owner is told', async () => {
    const { h, row } = await queued();
    h.setSend(() => false);
    let updates = 0;
    const orig = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const b = orig(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (t === 'holler_requests') {
        const u = b.update.bind(b);
        b.update = (patch: unknown) => {
          updates += 1;
          if (updates >= 2) h.db.failOn['holler_requests.update'] = 'boom';
          return u(patch);
        };
      }
      return b;
    }) as never;
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: false, error: expect.stringContaining('could not be put back') });
    h.db.from = orig as never;
    delete h.db.failOn['holler_requests.update'];
    expect(logs.join('\n')).toContain('could not be put back in the queue');
  });

  it('D2-P2-4: HOLLER_OPTOUT_SECRET under 32 characters is refused', async () => {
    const { h, row } = await queued();
    h.deps.optoutSecret = 'short-secret';
    expect(await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true })).toMatchObject({ ok: false, error: expect.stringContaining('32') });
  });

  it('D2-P2-3 / P2: the purge reads only wiped rows, oldest first, past any number of live rows', async () => {
    const { h, row } = await queued();
    const { purgeInvites } = await import('@/lib/requests/routed-expiry');
    const live = row.id;
    const wiped = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
    for (let i = 0; i < 3; i++) h.db.rows('holler_requests').push({ id: wiped(i), purged_at: T0.toISOString(), status: 'closed' });
    let id = 1;
    // 600 rows of the live request, all OLDER than the wiped ones: a bounded read of arbitrary rows would never reach the wiped ones.
    for (let i = 0; i < 600; i++) h.db.rows('holler_request_invites').push({ id: id++, request_id: live, created_at: '2026-11-01T00:00:00.000Z' });
    for (let i = 0; i < 3; i++) h.db.rows('holler_request_invites').push({ id: id++, request_id: wiped(i), created_at: `2026-11-1${i}T00:00:00.000Z` });
    expect(await purgeInvites(h.deps.db, 2)).toBe(2);
    // Oldest first: the newest wiped one is the one left.
    expect(h.db.rows('holler_request_invites').filter((r) => r.request_id !== live).map((r) => r.request_id)).toEqual([wiped(2)]);
    expect(await purgeInvites(h.deps.db, 2)).toBe(1);
    expect(h.db.rows('holler_request_invites').filter((r) => r.request_id === live)).toHaveLength(600);
  });
});
