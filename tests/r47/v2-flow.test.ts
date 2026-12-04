// Round 47 with the switches ON, against the in-memory database: the count line, the status page, the owner queue (handled, no match,
// invites with their caps, opt-out and the one-time reply), the Spanish flow, and the honesty of every resident email.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeRequest, confirmRequest, createRequest, replyToRequest, type RequestDeps } from '@/lib/requests/service';
import { loadStatus } from '@/lib/requests/status';
import { closeNoMatch, inviteBusiness, inviteEmailHash, listQueue, markHandled } from '@/lib/requests/owner';
import { loadInvite, optOut, replyViaInvite } from '@/lib/requests/invite-reply';
import { countFromProfiles, previewSignal } from '@/lib/requests/precount';
import { linkToken } from '@/lib/requests/tokens';
import { RESIDENT, SECRET, T0, VALID, harness, profile, tokenIn, type Harness } from '../requests/helpers';

vi.mock('server-only', () => ({}));

const OPT = 'optout-secret-for-tests-0123456789abcdef';

const DAY = 86_400_000;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function on(h: Harness, over: Partial<RequestDeps> = {}): RequestDeps {
  Object.assign(h.deps, { v2: true, routing: true, invites: true, optoutSecret: OPT, ...over });
  return h.deps;
}

function statusTokenIn(text: string): string {
  const m = text.match(/\/request\/status\?token=([A-Za-z0-9_-]{43})/);
  if (!m) throw new Error('no status link');
  return m[1];
}

async function live(h: Harness, over: Record<string, unknown> = {}) {
  await createRequest(h.deps, { ...VALID, ...over }, '203.0.113.9');
  const confirmMail = h.sent[h.sent.length - 1];
  const res = await confirmRequest(h.deps, tokenIn(confirmMail.text, '/request/confirm'));
  const row = h.db.rows('holler_requests')[h.db.rows('holler_requests').length - 1];
  return { confirmMail, res, row, liveMail: h.sent[h.sent.length - 1] };
}

describe('the "who will see it" count (unit 1)', () => {
  it('counts real members that do the trade near the ZIP, by the matcher confirmRequest uses; never padded', () => {
    const now = T0;
    const sig = previewSignal('roofing', '30301', now)!;
    const profiles = [
      profile('near-roofer') as never,
      profile('near-roofer-2', { lat: 33.75, lon: -84.39 }) as never,
      profile('far-roofer', { lat: 40.7, lon: -74.0, state: 'NY' }) as never,
      profile('near-painter', { categories: ['painting'] }) as never,
    ];
    expect(countFromProfiles(sig, 'roofing', profiles, now)).toBe(2);
    expect(countFromProfiles(sig, 'roofing', [], now)).toBe(0);
    expect(previewSignal('roofing', '00000', now)).toBeNull();
  });

  it('agrees with what confirm actually matched', async () => {
    const h = harness();
    on(h);
    const { row } = await live(h);
    const sig = previewSignal('roofing', '30301', T0)!;
    const profiles = h.db.rows('holler_profiles') as never[];
    expect(row.matched_members).toBe(1);
    expect(countFromProfiles(sig, 'roofing', profiles, T0)).toBe(row.matched_members);
  });
});

describe('create and confirm with HOLLER_REQUESTS_V2 on', () => {
  it('stores the status token hash and the language, and the emails carry the status link (Spanish)', async () => {
    const h = harness();
    on(h);
    const { confirmMail, res, row, liveMail } = await live(h, { lang: 'es' });
    expect(row.lang).toBe('es');
    expect(row.status_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(confirmMail.subject).toBe('Confirme su solicitud en Holler');
    expect(confirmMail.text).toContain('/request/confirm?token=');
    expect(confirmMail.text).toContain('&lang=es');
    expect(confirmMail.text).toMatch(/\/request\/status\?token=/);
    expect(res).toMatchObject({ state: 'confirmed', lang: 'es' });
    expect(liveMail.subject).toBe('Su solicitud está publicada en Holler');
    expect(liveMail.text).toContain('/request/status?token=');
    for (const m of [confirmMail, liveMail]) expect(m.text + m.html).not.toMatch(/—/);
  });

  it('with no member near: the live email says so honestly, and routing queues it for the owner once', async () => {
    const h = harness({ holler_profiles: [] });
    on(h);
    const { row, liveMail } = await live(h);
    expect(row.matched_members).toBe(0);
    expect(row.route_state).toBe('queued');
    expect(liveMail.text).toContain('No business on Holler does Roofing near you yet. Holler will look for one and email you.');
    expect(liveMail.text).not.toContain('We sent this to matching businesses near you');
  });

  it('routing off: no queue, and the line does not promise a search', async () => {
    const h = harness({ holler_profiles: [] });
    on(h, { routing: false, invites: false });
    const { row, liveMail } = await live(h);
    expect(row.route_state ?? null).toBeNull();
    expect(liveMail.text).toContain('so your request may get no replies');
    expect(liveMail.text).not.toContain('Holler will look');
  });

  it('a request that matched someone is not queued', async () => {
    const h = harness();
    on(h);
    const { row } = await live(h);
    expect(row.route_state ?? null).toBeNull();
  });
});

describe('the resident status page (unit 3)', () => {
  it('pending, then open with days left and reply names, then closed; never the email address', async () => {
    const h = harness();
    on(h);
    await createRequest(h.deps, VALID, '203.0.113.9');
    const token = statusTokenIn(h.sent[0].text);
    const pending = await loadStatus(h.deps.db, token, SECRET, T0);
    expect(pending).toMatchObject({ status: 'pending', replies: [] });

    await confirmRequest(h.deps, tokenIn(h.sent[0].text, '/request/confirm'));
    const match = h.db.rows('holler_matches').find((m) => m.user_id === 'u-near')!;
    await replyToRequest(h.deps, {
      user: { id: 'u-near', email: 'biz@near.test' },
      profile: { business_name: 'Near Roofing LLC', city: 'Atlanta', state: 'GA', email_verified_at: '2026-11-01T00:00:00Z', subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z' },
      matchId: match.id,
      message: 'We can come by Tuesday to take a look at the roof.',
    });
    h.db.rows('holler_profiles').find((p) => p.user_id === 'u-near')!.business_name = 'Near Roofing LLC';
    const open = await loadStatus(h.deps.db, token, SECRET, new Date(T0.getTime() + 2 * DAY));
    expect(open).toMatchObject({ status: 'open', daysLeft: 12, matched: 1, replies: [{ name: 'Near Roofing LLC', place: 'Atlanta, GA' }] });
    expect(JSON.stringify(open)).not.toContain(RESIDENT);
    // The reply text is never stored, so it is never shown.
    expect(JSON.stringify(open)).not.toContain('Tuesday');

    const closed = await closeRequest(h.deps, (open as { closeToken: string }).closeToken);
    expect(closed.state).toBe('closed');
    expect(closed.statusUrl).toContain('/request/status?token=');
    const after = await loadStatus(h.deps.db, token, SECRET, new Date(T0.getTime() + 2 * DAY));
    expect(after).toMatchObject({ status: 'closed', summary: null, closeToken: null, replies: [{ name: 'Near Roofing LLC' }] });
  });

  it('unknown, malformed or other-kind tokens are invalid', async () => {
    const h = harness();
    on(h);
    await createRequest(h.deps, VALID, '203.0.113.9');
    const id = h.db.rows('holler_requests')[0].id as string;
    expect(await loadStatus(h.deps.db, 'nope', SECRET)).toBe('invalid');
    expect(await loadStatus(h.deps.db, linkToken('close', id, SECRET), SECRET)).toBe('invalid');
    expect(await loadStatus(h.deps.db, linkToken('status', id, SECRET), SECRET)).not.toBe('invalid');
  });
});

describe('the owner queue (unit 2)', () => {
  async function queued() {
    const h = harness({ holler_profiles: [] });
    on(h);
    const { row } = await live(h);
    row.route_notify_attempts = 0; // the column's database default (migration 0047)
    return { h, row };
  }

  it('lists the waiting request with its filtered text only', async () => {
    const { h, row } = await queued();
    const q = await listQueue(h.deps.db, T0);
    expect(q?.waiting.map((x) => x.id)).toEqual([row.id]);
    expect(q?.waiting[0].summary).not.toContain('404-555-1212');
    expect(JSON.stringify(q)).not.toContain(RESIDENT);
  });

  it('mark handled keeps the note and leaves the request open', async () => {
    const { h, row } = await queued();
    expect(await markHandled(h.deps, row.id, 'Called two roofers.')).toMatchObject({ ok: true });
    expect(row).toMatchObject({ route_state: 'handled', route_note: 'Called two roofers.', status: 'open' });
    expect(await markHandled(h.deps, row.id, 'again')).toMatchObject({ ok: false });
    expect(await markHandled(h.deps, 'not-a-uuid', 'x')).toMatchObject({ ok: false });
  });

  it('close as no match: an honest email first, then the request closes and the address is wiped', async () => {
    const { h, row } = await queued();
    const before = h.sent.length;
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: true, message: expect.stringContaining('Email sent') });
    const mail = h.sent[before];
    expect(mail.to).toBe(RESIDENT);
    expect(mail.subject).toBe('No business found for your request on Holler');
    expect(mail.text).toContain('did not find one that could take it');
    expect(row).toMatchObject({ status: 'closed', email: null, description: null, public_summary: null, route_state: 'no_match' });
  });

  it('close as no match changes nothing when the email cannot be sent', async () => {
    const { h, row } = await queued();
    h.setSend(() => false);
    expect(await closeNoMatch(h.deps, row.id)).toMatchObject({ ok: false, error: expect.stringContaining('Email not sent') });
    expect(row).toMatchObject({ status: 'open', email: RESIDENT, route_state: 'queued' });
  });

  it('invites: one email per address per request, 3 per request, opt-out respected, nothing stored but a hash', async () => {
    const { h, row } = await queued();
    const inv = (email: string, name = 'Peach Roofing LLC') => inviteBusiness(h.deps, { id: row.id, email, name, place: 'Decatur, GA', lang: 'en', confirmed: true });
    expect(await inviteBusiness(h.deps, { id: row.id, email: 'a@peach.test', name: 'Peach', place: '', lang: 'en', confirmed: false })).toMatchObject({ ok: false });
    const before = h.sent.length;
    expect(await inv('Office@Peach.test')).toMatchObject({ ok: true });
    const mail = h.sent[before];
    expect(mail.to).toBe('Office@Peach.test');
    expect(mail.headers?.['List-Unsubscribe']).toMatch(/\/request\/optout\?token=/);
    expect(mail.text).toContain('/request/invite?token=');
    expect(mail.text).toContain('/signup');
    expect(mail.text).toContain('2535 Dallas Highway');
    expect(mail.text).not.toContain(RESIDENT);
    expect(mail.text).not.toContain('404-555-1212');
    expect(JSON.stringify(h.db.rows('holler_request_invites'))).not.toMatch(/peach\.test/i);
    expect(h.db.rows('holler_request_invites')[0].email_hash).toBe(inviteEmailHash('office@peach.test', OPT));
    // Same address again (any case): refused, no second email.
    expect(await inv('office@peach.test')).toMatchObject({ ok: false });
    expect(h.sent.length).toBe(before + 1);
    // Opted out: refused.
    h.db.rows('holler_request_optouts').push({ email_hash: inviteEmailHash('no@thanks.test', OPT) });
    expect(await inv('no@thanks.test')).toMatchObject({ ok: false, error: expect.stringContaining('opted out') });
    expect(await inv('b@two.test')).toMatchObject({ ok: true });
    expect(await inv('c@three.test')).toMatchObject({ ok: true });
    expect(await inv('d@four.test')).toMatchObject({ ok: false, error: expect.stringContaining('3 invites') });
  });

  it('invites: 20 a day across requests; off switch refuses', async () => {
    const { h, row } = await queued();
    for (let i = 0; i < 20; i++) h.db.rows('holler_request_invites').push({ id: 1000 + i, request_id: `other-${i}`, email_hash: 'x'.repeat(64), created_at: T0.toISOString() });
    expect(await inviteBusiness(h.deps, { id: row.id, email: 'a@b.test', name: 'Peach Roofing', place: '', lang: 'en', confirmed: true })).toMatchObject({ ok: false, error: expect.stringContaining('20 invites') });
    h.deps.invites = false;
    expect(await inviteBusiness(h.deps, { id: row.id, email: 'a@b.test', name: 'Peach Roofing', place: '', lang: 'en', confirmed: true })).toMatchObject({ ok: false, error: expect.stringContaining('off') });
  });

  it('the invited business replies once through the relay; a second try is refused; it counts toward the cap', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: 'Decatur, GA', lang: 'en', confirmed: true });
    const token = h.sent[h.sent.length - 1].text.match(/\/request\/invite\?token=([A-Za-z0-9_-]{43})/)![1];
    const view = await loadInvite(h.deps.db, token, T0);
    expect(view).toMatchObject({ state: 'ok', businessName: 'Peach Roofing LLC' });
    expect(JSON.stringify(view)).not.toContain(RESIDENT);
    const before = h.sent.length;
    const r = await replyViaInvite(h.deps, { token, email: 'office@peach.test', message: 'We can look at the roof Thursday morning.' }, '198.51.100.7');
    expect(r.code).toBe('sent');
    const relay = h.sent[before];
    expect(relay).toMatchObject({ to: RESIDENT, replyTo: 'office@peach.test' });
    expect(relay.subject).toBe('Peach Roofing LLC replied to your request on Holler');
    expect(JSON.stringify(h.db.rows('holler_request_invites'))).not.toContain('Thursday');
    expect((await replyViaInvite(h.deps, { token, email: 'office@peach.test', message: 'Second try at a reply here.' }, '198.51.100.7')).code).toBe('used');
    expect(await loadInvite(h.deps.db, token, T0)).toMatchObject({ state: 'used' });
    const status = await loadStatus(h.deps.db, linkToken('status', row.id, SECRET), SECRET, T0);
    expect(status).toMatchObject({ replies: [{ name: 'Peach Roofing LLC', place: 'Decatur, GA' }] });
  });

  it('a failed send releases the one use', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    const token = h.sent[h.sent.length - 1].text.match(/\/request\/invite\?token=([A-Za-z0-9_-]{43})/)![1];
    h.setSend(() => false);
    expect((await replyViaInvite(h.deps, { token, email: 'office@peach.test', message: 'We can look at the roof Thursday morning.' }, '1.2.3.4')).code).toBe('send_failed');
    expect(h.db.rows('holler_request_invites')[0].replied_at).toBeNull();
  });

  it('opt-out records the hash and the address is never invited again', async () => {
    const { h, row } = await queued();
    await inviteBusiness(h.deps, { id: row.id, email: 'office@peach.test', name: 'Peach Roofing LLC', place: '', lang: 'en', confirmed: true });
    const opt = h.sent[h.sent.length - 1].text.match(/\/request\/optout\?token=([A-Za-z0-9_-]{43})/)![1];
    expect(await optOut(h.deps.db, opt)).toBe('done');
    expect(await optOut(h.deps.db, opt)).toBe('done');
    expect(h.db.rows('holler_request_optouts')).toHaveLength(1);
    expect(await optOut(h.deps.db, 'x')).toBe('invalid');
  });

  it('a member reply is refused as full when 5 replies exist counting invite replies', async () => {
    const h = harness();
    on(h);
    const { row } = await live(h);
    for (let i = 0; i < 5; i++) h.db.rows('holler_request_invites').push({ id: 50 + i, request_id: row.id, email_hash: String(i).repeat(64).slice(0, 64), replied_at: T0.toISOString() });
    const match = h.db.rows('holler_matches').find((m) => m.user_id === 'u-near')!;
    const res = await replyToRequest(h.deps, {
      user: { id: 'u-near', email: 'biz@near.test' },
      profile: { business_name: 'Near Roofing LLC', city: 'Atlanta', state: 'GA', email_verified_at: '2026-11-01T00:00:00Z', subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z' },
      matchId: match.id,
      message: 'We can come by Tuesday to take a look at the roof.',
    });
    expect(res.code).toBe('full');
  });
});
