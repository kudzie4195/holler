import { z } from 'zod';
import { LIMITS } from '@/lib/auth/limits';
import { contactAddress } from '@/lib/email/templates';
import { cleanBusinessName } from '@/lib/email/request-emails';
import { renderReplyV2 } from '@/lib/email/request-emails-v2';
import { parseLang, type Lang } from '@/lib/i18n';
import { MAX_REPLIES_PER_REQUEST } from './constants';
import {
  closeUrlFor,
  inviteReplyCount,
  isOpen,
  placeLabel,
  readV2Fields,
  requestById,
  statusUrlFor,
  tradeLabelIn,
  type Db,
  type RequestDeps,
} from './service';
import { hashToken, isTokenShape } from './tokens';
import { parseReplyMessage } from './validate';

/**
 * Round 47 (HOLLER_REQUEST_INVITES): an invited business replies ONCE, without an account, through the link in its invite email
 * (/request/invite?token=...). The reply reaches the resident through the same relay as a member reply: one email from Holler to the
 * resident's address, the business's own address as Reply-To, the close and report links. The reply text is never stored, and neither is
 * the business address it typed (it is only the Reply-To of that one email, which is how the resident's answer reaches it). The name
 * the resident sees is the one the owner entered for the invite; the replier cannot change it, and the email says the business was
 * invited and is not a Holler member. The link is single use: replied_at is claimed before the email goes out (the 0047 database guard
 * checks the request is open and has fewer than 5 replies of either kind, with the request row locked) and released if the send fails.
 */

interface InviteRow {
  id: number;
  request_id: string;
  business_name: string;
  business_place: string | null;
  lang: string;
  replied_at: string | null;
}

export interface InviteView {
  state: 'ok' | 'used' | 'closed' | 'full';
  lang: Lang;
  tradeLabel: string;
  place: string;
  summary: string | null;
  businessName: string;
}

async function findInvite(db: Db, token: unknown): Promise<InviteRow | null | 'error'> {
  if (!isTokenShape(token)) return null;
  const { data, error } = await db
    .from('holler_request_invites')
    .select('id, request_id, business_name, business_place, lang, replied_at')
    .eq('reply_token_hash', hashToken('invite', token))
    .maybeSingle();
  if (error) return 'error';
  return (data as InviteRow | null) ?? null;
}

async function replyCount(db: Db, requestId: string): Promise<number | null> {
  const { count, error } = await db.from('holler_request_replies').select('id', { count: 'exact', head: true }).eq('request_id', requestId);
  const viaInvite = await inviteReplyCount(db, requestId);
  if (error || viaInvite === null) return null;
  return (count ?? 0) + viaInvite;
}

/** What the reply page shows. Reads only: opening the link (an email scanner does) uses nothing up. */
export async function loadInvite(db: Db, token: unknown, now: Date = new Date()): Promise<InviteView | 'invalid' | 'error'> {
  const inv = await findInvite(db, token);
  if (inv === 'error') return 'error';
  if (!inv) return 'invalid';
  const lang = parseLang(inv.lang);
  const found = await requestById(db, inv.request_id);
  if (found.error) return 'error';
  const r = found.row;
  if (!r) return 'invalid';
  const base = { lang, tradeLabel: tradeLabelIn(lang, r.trade), place: placeLabel(r), businessName: inv.business_name };
  if (inv.replied_at) return { ...base, state: 'used', summary: null };
  if (!isOpen(r, now)) return { ...base, state: 'closed', summary: null };
  const n = await replyCount(db, r.id);
  if (n === null) return 'error';
  if (n >= MAX_REPLIES_PER_REQUEST) return { ...base, state: 'full', summary: null };
  return { ...base, state: 'ok', summary: r.public_summary };
}

export type InviteReplyCode = 'sent' | 'invalid_link' | 'used' | 'closed' | 'full' | 'bad_email' | 'bad_message' | 'limited' | 'send_failed' | 'unavailable';

const emailSchema = z.string().trim().max(254).pipe(z.email());

export async function replyViaInvite(
  deps: RequestDeps,
  input: { token: unknown; email: unknown; message: unknown },
  ip: string,
): Promise<{ code: InviteReplyCode; lang: Lang; error?: string }> {
  const now = (deps.now ?? (() => new Date()))();
  if (!deps.invites || !deps.secret) return { code: 'unavailable', lang: 'en' };
  const inv = await findInvite(deps.db, input.token);
  if (inv === 'error') return { code: 'unavailable', lang: 'en' };
  if (!inv) return { code: 'invalid_link', lang: 'en' };
  const lang = parseLang(inv.lang);
  if (inv.replied_at) return { code: 'used', lang };

  // The owner-entered name, never one the replier types (review P2-4).
  const name = cleanBusinessName(inv.business_name);
  const email = emailSchema.safeParse(input.email);
  if (!email.success) return { code: 'bad_email', lang };
  const msg = parseReplyMessage(input.message);
  if (!msg.ok) return { code: 'bad_message', lang, error: msg.error };

  const limited = await deps.hit([LIMITS.inviteReplyIp(ip)]);
  if (limited === 'limited') return { code: 'limited', lang };

  const found = await requestById(deps.db, inv.request_id);
  if (found.error) return { code: 'unavailable', lang };
  const r = found.row;
  if (!r || !isOpen(r, now)) return { code: 'closed', lang };
  const n = await replyCount(deps.db, r.id);
  if (n === null) return { code: 'unavailable', lang };
  if (n >= MAX_REPLIES_PER_REQUEST) return { code: 'full', lang };

  // Claim the one use first, so two clicks can never send two replies.
  const { data: won, error: cErr } = await deps.db
    .from('holler_request_invites')
    .update({ replied_at: now.toISOString() })
    .eq('id', inv.id)
    .is('replied_at', null)
    .select('id');
  if (cErr) {
    const text = `${cErr.code ?? ''} ${cErr.message ?? ''}`;
    if (/holler_request_reply_cap/.test(text)) return { code: 'full', lang };
    if (/holler_request_not_open/.test(text)) return { code: 'closed', lang };
    return { code: 'unavailable', lang };
  }
  if (!won || (won as unknown[]).length === 0) return { code: 'used', lang };
  const release = () => deps.db.from('holler_request_invites').update({ replied_at: null }).eq('id', inv.id);

  // Read once more right before sending: a close that landed in between deleted the address, and nothing may go to it.
  const latest = await requestById(deps.db, r.id);
  if (latest.error || !latest.row || !isOpen(latest.row, now) || !latest.row.email) {
    await release();
    return { code: latest.error ? 'unavailable' : 'closed', lang };
  }
  const reqLang = deps.v2 ? (await readV2Fields(deps.db, r.id)).lang : 'en';
  const common = {
    businessName: name,
    businessPlace: inv.business_place,
    message: msg.message,
    place: placeLabel(r),
    reportAddress: contactAddress(),
    replyRef: `${r.public_id}-i${inv.id}`,
  };
  const mail = renderReplyV2({
    ...common,
    lang: reqLang,
    tradeLabel: tradeLabelIn(reqLang, r.trade),
    closeUrl: closeUrlFor(deps.siteUrl, r.id, deps.secret, deps.v2 ? reqLang : undefined),
    // The status page exists only for requests made with HOLLER_REQUESTS_V2 on.
    statusUrl: deps.v2 ? statusUrlFor(deps.siteUrl, r.id, deps.secret) : null,
    invited: true,
  });
  const sent = await deps
    .send({ to: latest.row.email, replyTo: email.data, subject: mail.subject, html: mail.html, text: mail.text })
    .catch(() => false);
  if (!sent) {
    await release();
    return { code: 'send_failed', lang };
  }
  return { code: 'sent', lang };
}

/** Opt-out link: the address behind this invite is never emailed again. 'done' also for a repeat click. */
export async function optOut(db: Db, token: unknown): Promise<'done' | 'invalid' | 'error'> {
  if (!isTokenShape(token)) return 'invalid';
  const { data, error } = await db.from('holler_request_invites').select('email_hash').eq('optout_token_hash', hashToken('optout', token)).maybeSingle();
  if (error) return 'error';
  if (!data) return 'invalid';
  const { error: uErr } = await db.from('holler_request_optouts').upsert([{ email_hash: (data as { email_hash: string }).email_hash }], { onConflict: 'email_hash', ignoreDuplicates: true });
  return uErr ? 'error' : 'done';
}
