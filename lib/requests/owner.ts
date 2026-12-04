import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { renderInvite, renderNoMatch } from '@/lib/email/request-emails-v2';
import { parseLang, type Lang } from '@/lib/i18n';
import { DAY_MS, MAX_INVITES_PER_DAY, MAX_INVITES_PER_REQUEST, MAX_REPLIES_PER_REQUEST, ROUTE_NOTE_MAX } from './constants';
import { closeRequest, inviteReplyCount, isOpen, readV2Fields, tradeLabelIn, type Db, type RequestDeps, type RequestRow } from './service';
import { hashToken, linkToken, randomToken } from './tokens';
import { tradeLabel } from './trades';
import { cleanBusinessName } from '@/lib/email/request-emails';

/**
 * Round 47 (HOLLER_REQUEST_ROUTING, HOLLER_REQUEST_INVITES): the owner queue. Requests that went live and matched no member wait here
 * (route_state 'queued'). The owner can mark one handled with a note, close it as "no match" (the resident gets an honest email, then it
 * closes like any close: email address and description wiped at once), or, with invites on, invite ONE business by email.
 *
 * Every function here is called only after the owner gate (lib/requests/owner-gate.ts) said yes. None returns the resident's email.
 * Invites: no business address is stored, only a keyed hash of it (inviteEmailHash, HMAC with HOLLER_OPTOUT_SECRET), so the same address is never emailed twice for one
 * request, and an opted-out address (holler_request_optouts) is never emailed again. At most 3 invites per request and 20 a day.
 */

export interface QueueItem {
  id: string;
  trade: string;
  tradeLabel: string;
  zip: string;
  city: string | null;
  state: string | null;
  lat: number | null;
  lon: number | null;
  summary: string | null;
  confirmedAt: string | null;
  routedAt: string | null;
  routeState: 'queued' | 'handled' | 'closing' | 'no_match';
  routeNote: string | null;
  open: boolean;
  invites: number;
  inviteReplies: number;
}

const QUEUE_COLUMNS =
  'id, status, trade, zip, city, state, lat, lon, public_summary, email, expires_at, confirmed_at, routed_at, route_state, route_note, route_done_at';

interface QueueRow extends Pick<RequestRow, 'id' | 'status' | 'trade' | 'zip' | 'city' | 'state' | 'lat' | 'lon' | 'public_summary' | 'email' | 'expires_at' | 'confirmed_at'> {
  routed_at: string | null;
  route_state: 'queued' | 'handled' | 'closing' | 'no_match';
  route_note: string | null;
}

/** The queue (oldest first, still waiting) and the last 30 days of handled ones (newest first). The resident's email is never selected for output. */
export async function listQueue(db: Db, now: Date = new Date()): Promise<{ waiting: QueueItem[]; done: QueueItem[] } | null> {
  const since = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const [w, d] = await Promise.all([
    db.from('holler_requests').select(QUEUE_COLUMNS).eq('route_state', 'queued').order('routed_at', { ascending: true }).limit(50),
    db.from('holler_requests').select(QUEUE_COLUMNS).in('route_state', ['handled', 'closing', 'no_match']).gte('routed_at', since).order('routed_at', { ascending: false }).limit(30),
  ]);
  if (w.error || d.error) return null;
  const rows = [...((w.data ?? []) as QueueRow[]), ...((d.data ?? []) as QueueRow[])];
  const invites = new Map<string, { sent: number; replied: number }>();
  if (rows.length > 0) {
    const { data } = await db.from('holler_request_invites').select('request_id, replied_at').in('request_id', rows.map((r) => r.id));
    for (const i of (data ?? []) as { request_id: string; replied_at: string | null }[]) {
      const v = invites.get(i.request_id) ?? { sent: 0, replied: 0 };
      v.sent += 1;
      if (i.replied_at) v.replied += 1;
      invites.set(i.request_id, v);
    }
  }
  const item = (r: QueueRow): QueueItem => ({
    id: r.id,
    trade: r.trade,
    tradeLabel: tradeLabel(r.trade),
    zip: r.zip,
    city: r.city,
    state: r.state,
    lat: r.lat,
    lon: r.lon,
    summary: r.public_summary,
    confirmedAt: r.confirmed_at,
    routedAt: r.routed_at,
    routeState: r.route_state,
    routeNote: r.route_note,
    open: isOpen(r, now),
    invites: invites.get(r.id)?.sent ?? 0,
    inviteReplies: invites.get(r.id)?.replied ?? 0,
  });
  return { waiting: ((w.data ?? []) as QueueRow[]).map(item), done: ((d.data ?? []) as QueueRow[]).map(item) };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function queued(db: Db, id: unknown): Promise<QueueRow | null | 'error'> {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const { data, error } = await db.from('holler_requests').select(QUEUE_COLUMNS).eq('id', id).maybeSingle();
  if (error) return 'error';
  const r = (data as QueueRow | null) ?? null;
  return r && r.route_state === 'queued' ? r : null;
}

export type OwnerResult = { ok: true; message: string } | { ok: false; error: string };

const NOT_FOUND: OwnerResult = { ok: false, error: 'That request is not waiting in the queue any more. Reload the page.' };
const FAILED: OwnerResult = { ok: false, error: 'Something went wrong. Nothing was changed. Try again.' };

/** "Mark handled": the request leaves the queue with the owner's note. It stays open for replies as before. */
export async function markHandled(deps: Pick<RequestDeps, 'db' | 'now'>, id: unknown, note: unknown, ): Promise<OwnerResult> {
  const r = await queued(deps.db, id);
  if (r === 'error') return FAILED;
  if (!r) return NOT_FOUND;
  const text = (typeof note === 'string' ? note : '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if ([...text].length > ROUTE_NOTE_MAX) return { ok: false, error: `Keep the note under ${ROUTE_NOTE_MAX} characters.` };
  const now = (deps.now ?? (() => new Date()))();
  const { error } = await deps.db
    .from('holler_requests')
    .update({ route_state: 'handled', route_note: text || null, route_done_at: now.toISOString() })
    .eq('id', r.id)
    .eq('route_state', 'queued');
  return error ? FAILED : { ok: true, message: 'Marked handled.' };
}

/**
 * "Close as no match": the resident gets the honest "we did not find a business" email, then the request closes through closeRequest
 * (the same wipe as the resident's own close: email address, description and filtered text deleted at once, public record expired).
 * One atomic claim first (route_state 'queued' -> 'closing'), so a double click or a retry can never send the email twice. The email goes
 * before the close because the address is gone after it. The answer says exactly what happened.
 */
export async function closeNoMatch(deps: RequestDeps, id: unknown): Promise<OwnerResult> {
  if (!deps.secret) return FAILED;
  if (typeof id !== 'string' || !UUID_RE.test(id)) return NOT_FOUND;
  const now = (deps.now ?? (() => new Date()))();
  const { data: won, error: cErr } = await deps.db
    .from('holler_requests')
    .update({ route_state: 'closing', route_done_at: now.toISOString() })
    .eq('id', id)
    .eq('route_state', 'queued')
    // Not once it ran out: the expiry step owns it from then on (it may be sending at this moment). Not if expiry ever tried or settled
    // it (review D1-P2-4, D2-P2-2): the resident was told then.
    .gt('expires_at', now.toISOString())
    .eq('route_notify_attempts', 0)
    .is('route_notified_at', null)
    .select(QUEUE_COLUMNS);
  if (cErr) return FAILED;
  const r = ((won ?? []) as QueueRow[])[0];
  if (!r) {
    const { data: cur } = await deps.db.from('holler_requests').select('route_state, expires_at, route_notify_attempts, route_notified_at').eq('id', id).maybeSingle();
    const c = cur as { route_state: string | null; expires_at: string | null; route_notify_attempts: number | null; route_notified_at: string | null } | null;
    const ranOut = !!c && ((!!c.expires_at && Date.parse(c.expires_at) <= now.getTime()) || (c.route_notify_attempts ?? 0) > 0 || !!c.route_notified_at);
    return ranOut ? { ok: false, error: 'This request already ran out. Holler emails the resident itself; nothing was sent.' } : NOT_FOUND;
  }
  const finish = (state: 'no_match' | 'queued') =>
    deps.db.from('holler_requests').update(state === 'no_match' ? { route_state: 'no_match', route_done_at: now.toISOString() } : { route_state: 'queued', route_done_at: null }).eq('id', r.id).eq('route_state', 'closing');

  let emailed = false;
  if (r.email && (r.status === 'open' || r.status === 'pending')) {
    const lang = (await readV2Fields(deps.db, r.id)).lang;
    const place = r.city && r.state ? `${r.city}, ${r.state}` : (r.city ?? `ZIP ${r.zip}`);
    const mail = renderNoMatch({ lang, tradeLabel: tradeLabelIn(lang, r.trade), place, requestUrl: `${deps.siteUrl}${lang === 'es' ? '/es/request' : '/request'}` });
    const sent = await deps.send({ to: r.email, subject: mail.subject, html: mail.html, text: mail.text }).catch(() => false);
    if (!sent) {
      const { error: qErr } = await finish('queued');
      if (qErr) {
        // Left in 'closing' with no email sent: the expiry cleanup would close it without telling the resident (review D2-P2-4).
        console.error('[requests] close as no match: email not sent AND the request could not be put back in the queue', qErr.code ?? 'unknown');
        return { ok: false, error: 'Email not sent, and the request could not be put back in the queue. Check it before it is closed.' };
      }
      return { ok: false, error: 'Email not sent. The request is unchanged and back in the queue. Try again.' };
    }
    emailed = true;
  }
  const closed = await closeRequest(deps, linkToken('close', r.id, deps.secret));
  if (closed.state === 'error' || closed.state === 'invalid') {
    // The email went out and the claim stays 'closing', so it is never sent again. The address is wiped on schedule by the housekeeping.
    return {
      ok: false,
      error: emailed
        ? 'Email sent to the resident, but closing the request failed. It will not be emailed again; the scan cron closes it and deletes the address within about 15 minutes.'
        : 'No email was sent (no address on file), and closing the request failed. Try again later.',
    };
  }
  const { error } = await finish('no_match');
  if (error) console.error('[requests] queue state not updated', error.code ?? 'unknown');
  return {
    ok: true,
    message: emailed ? 'Email sent to the resident. Request closed as no match.' : 'No email sent: the request had already ended and its address was deleted. Marked no match.',
  };
}

/**
 * Keyed hash of the address as typed (trimmed, lower case): HMAC-SHA256 with HOLLER_OPTOUT_SECRET, a key used for nothing else, so the
 * table cannot confirm a guessed address. Only this is stored, never the address. The opt-out table stores the same value, so the key
 * must never be rotated (review D1-P2-3).
 */
/** HOLLER_OPTOUT_SECRET shorter than this is refused (review D2-P2-4). */
export const OPTOUT_SECRET_MIN = 32;

export function inviteEmailHash(email: string, secret: string): string {
  if (!secret) throw new Error('missing secret');
  return createHmac('sha256', secret).update(`holler-request:invite-email:v1:${email.trim().toLowerCase()}`).digest('hex');
}

const inviteSchema = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  name: z.string().trim().min(1).max(80),
  place: z.string().trim().max(80),
  lang: z.enum(['en', 'es']),
});

/**
 * "Invite a business": one email to one business address, for one queued request that is still open. Refused when invites are off, when
 * the address opted out, was already invited for this request, the request has 3 invites or already has 5 replies, or 20 invites went out
 * in the last 24 hours. The row is written first (its unique key settles a double click), then the email is sent; a failed send removes the
 * row again so nothing counts that never went out.
 */
export async function inviteBusiness(
  deps: RequestDeps,
  input: { id: unknown; email: unknown; name: unknown; place: unknown; lang: unknown; confirmed: unknown },
): Promise<OwnerResult> {
  if (!deps.invites) return { ok: false, error: 'Invites are off (HOLLER_REQUEST_INVITES).' };
  // Fail closed: without its own key the opt-out list cannot be checked, so nothing is sent (review D1-P2-3).
  if (!deps.optoutSecret || deps.optoutSecret.length < OPTOUT_SECRET_MIN) return { ok: false, error: `Invites need HOLLER_OPTOUT_SECRET, at least ${OPTOUT_SECRET_MIN} characters. Set it once and never change it.` };
  if (!deps.secret) return FAILED;
  if (input.confirmed !== true) return { ok: false, error: 'Tick the box to confirm before sending.' };
  const parsed = inviteSchema.safeParse({ email: input.email, name: input.name, place: typeof input.place === 'string' ? input.place : '', lang: parseLang(input.lang) });
  if (!parsed.success) return { ok: false, error: 'Check the business email and name.' };
  const name = cleanBusinessName(parsed.data.name);
  if (name === 'A business') return { ok: false, error: 'Enter the business name.' };
  const place = parsed.data.place ? cleanBusinessName(parsed.data.place) : null;
  const lang: Lang = parsed.data.lang;
  const now = (deps.now ?? (() => new Date()))();

  const r = await queued(deps.db, input.id);
  if (r === 'error') return FAILED;
  if (!r) return NOT_FOUND;
  if (!isOpen(r, now)) return { ok: false, error: 'This request is closed. Close it as no match or mark it handled instead.' };

  const hash = inviteEmailHash(parsed.data.email, deps.optoutSecret);
  const { data: opted, error: oErr } = await deps.db.from('holler_request_optouts').select('email_hash').eq('email_hash', hash).maybeSingle();
  if (oErr) return FAILED;
  if (opted) return { ok: false, error: 'That address opted out of Holler emails. It is never emailed again.' };

  const { data: mine, error: mErr } = await deps.db.from('holler_request_invites').select('id, request_id, created_at').eq('request_id', r.id);
  if (mErr) return FAILED;
  const forRequest = (mine ?? []) as { id: number }[];
  if (forRequest.length >= MAX_INVITES_PER_REQUEST) return { ok: false, error: `This request already has ${MAX_INVITES_PER_REQUEST} invites.` };
  const { count: today, error: dErr } = await deps.db
    .from('holler_request_invites')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', new Date(now.getTime() - DAY_MS).toISOString());
  if (dErr) return FAILED;
  if ((today ?? 0) >= MAX_INVITES_PER_DAY) return { ok: false, error: `${MAX_INVITES_PER_DAY} invites went out in the last 24 hours. Try again tomorrow.` };
  const { count: members, error: rErr } = await deps.db.from('holler_request_replies').select('id', { count: 'exact', head: true }).eq('request_id', r.id);
  const viaInvite = await inviteReplyCount(deps.db, r.id);
  if (rErr || viaInvite === null) return FAILED;
  if ((members ?? 0) + viaInvite >= MAX_REPLIES_PER_REQUEST) return { ok: false, error: `This request already has ${MAX_REPLIES_PER_REQUEST} replies.` };

  const replyToken = randomToken();
  const optoutToken = randomToken();
  const { data: rec, error: iErr } = await deps.db
    .from('holler_request_invites')
    .insert({
      request_id: r.id,
      email_hash: hash,
      business_name: name,
      business_place: place,
      lang,
      reply_token_hash: hashToken('invite', replyToken),
      optout_token_hash: hashToken('optout', optoutToken),
      created_at: now.toISOString(),
    })
    .select('id')
    .single();
  if (iErr || !rec) {
    if (/23505|duplicate|unique/i.test(`${iErr?.code ?? ''} ${iErr?.message ?? ''}`)) return { ok: false, error: 'That address was already invited for this request. Holler never emails it twice.' };
    return FAILED;
  }
  const place2 = r.city && r.state ? `${r.city}, ${r.state}` : (r.city ?? `ZIP ${r.zip}`);
  const q = lang === 'es' ? '&lang=es' : '';
  const mail = renderInvite({
    lang,
    tradeLabel: tradeLabelIn(lang, r.trade),
    place: place2,
    summary: r.public_summary,
    replyUrl: `${deps.siteUrl}/request/invite?token=${replyToken}${q}`,
    joinUrl: `${deps.siteUrl}${lang === 'es' ? '/es/signup' : '/signup'}`,
    optoutUrl: `${deps.siteUrl}/request/optout?token=${optoutToken}${q}`,
  });
  const optoutHttp = `${deps.siteUrl}/request/optout?token=${optoutToken}${q}`;
  const sent = await deps
    .send({
      to: parsed.data.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      // One-click opt-out (RFC 8058): a mail client POSTs List-Unsubscribe=One-Click to this URL; the route reads the token from it.
      headers: { 'List-Unsubscribe': `<${optoutHttp}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    })
    .catch(() => false);
  if (!sent) {
    await deps.db.from('holler_request_invites').delete().eq('id', (rec as { id: number }).id);
    return { ok: false, error: 'The invite could not be sent. Nothing was recorded. Try again.' };
  }
  return { ok: true, message: `Invite sent to ${name}.` };
}
