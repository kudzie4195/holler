import type { SupabaseClient } from '@supabase/supabase-js';
import { renderNoMatch } from '@/lib/email/request-emails-v2';
import { parseLang } from '@/lib/i18n';
import type { RequestEmail } from './mailer';
import { ENDED_WIPE, inviteReplyCount, tradeLabelIn } from './service';

/**
 * Round 47 review P1-1: the promise "Holler will look for one and email you" (form, live email, status page; shown only with
 * HOLLER_REQUEST_ROUTING on) is kept on every path. A request that went into the owner queue (route_state 'queued' or 'handled': the
 * owner never acted, marked it handled, or invited businesses that did not answer) and runs out with NO reply of either kind gets the
 * honest "we did not find a business" email, then closes at once: email address, description and filtered text wiped (the email says
 * so). Requests the owner closed as no match were emailed then (route_state 'no_match' or 'closing') and are never emailed again.
 *
 * Send, then wipe. Each request is claimed first (route_notified_at, set once), so it is emailed at most once. If the send fails it is
 * logged and the request is left alone: the 30-day housekeeping wipes the address on its normal schedule (purgeEndedRequests).
 * Also here: invite rows (keyed address hashes, token hashes, names) are deleted once their request has been wiped.
 * Run by the scan cron through lib/requests/purge-run.ts, only while HOLLER_REQUESTS_V2 or HOLLER_REQUEST_ROUTING is on. Never throws.
 */

type Db = SupabaseClient;

export interface RoutedDeps {
  db: Db;
  send: (msg: RequestEmail) => Promise<boolean>;
  siteUrl: string;
  now?: () => Date;
}

export interface RoutedResult {
  /** "No business found" emails sent (and those requests closed). */
  notified: number;
  /** Sends that failed (logged; wiped on schedule). */
  failed: number;
  /** Ran out with at least one reply: nothing to send, marked done. */
  answered: number;
  /** Invite rows deleted with their wiped request. */
  invitesPurged: number;
  error: string | null;
}

export const ROUTED_BATCH = 50;

interface Candidate {
  id: string;
  trade: string;
  zip: string;
  city: string | null;
  state: string | null;
  email: string | null;
  lang: string | null;
}

export async function runRoutedExpiry(deps: RoutedDeps, limit: number = ROUTED_BATCH): Promise<RoutedResult> {
  const out: RoutedResult = { notified: 0, failed: 0, answered: 0, invitesPurged: 0, error: null };
  const errors: string[] = [];
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  try {
    const { data, error } = await deps.db
      .from('holler_requests')
      .select('id, trade, zip, city, state, email, lang')
      .eq('status', 'open')
      .in('route_state', ['queued', 'handled'])
      .lte('expires_at', nowIso)
      .is('route_notified_at', null)
      .not('email', 'is', null)
      .limit(limit);
    if (error) errors.push(error.message);
    for (const r of (data ?? []) as Candidate[]) {
      if (!r.email) continue;
      const { count: members, error: rErr } = await deps.db.from('holler_request_replies').select('id', { count: 'exact', head: true }).eq('request_id', r.id);
      const invited = await inviteReplyCount(deps.db, r.id);
      if (rErr || invited === null) {
        errors.push(rErr?.message ?? 'invite replies not readable');
        continue;
      }
      // Claim once: whatever happens next, this request is never emailed by this step again.
      const { data: won, error: cErr } = await deps.db
        .from('holler_requests')
        .update({ route_notified_at: nowIso })
        .eq('id', r.id)
        .is('route_notified_at', null)
        .select('id');
      if (cErr) {
        errors.push(cErr.message);
        continue;
      }
      if (!won || (won as unknown[]).length === 0) continue;
      if ((members ?? 0) + invited > 0) {
        // It got at least one reply, by email: the resident heard from a business. Nothing to send.
        out.answered += 1;
        continue;
      }
      const lang = parseLang(r.lang);
      const place = r.city && r.state ? `${r.city}, ${r.state}` : (r.city ?? `ZIP ${r.zip}`);
      const mail = renderNoMatch({ lang, tradeLabel: tradeLabelIn(lang, r.trade), place, requestUrl: `${deps.siteUrl}${lang === 'es' ? '/es/request' : '/request'}` });
      const sent = await deps.send({ to: r.email, subject: mail.subject, html: mail.html, text: mail.text }).catch(() => false);
      if (!sent) {
        out.failed += 1;
        console.error('[requests] no-match email not sent; the address is wiped on schedule');
        continue;
      }
      out.notified += 1;
      // The email says the request is closed and the address deleted: make it true now.
      const { error: wErr } = await deps.db
        .from('holler_requests')
        .update({ ...ENDED_WIPE, status: 'closed', closed_at: nowIso, purged_at: nowIso, route_state: 'no_match', route_done_at: nowIso })
        .eq('id', r.id)
        .eq('status', 'open');
      if (wErr) errors.push(wErr.message);
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  try {
    out.invitesPurged = await purgeInvites(deps.db);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  out.error = errors.length ? errors.join('; ').slice(0, 300) : null;
  return out;
}

/** Deletes the invite rows of requests whose personal data has been wiped (purged_at set). Bounded; the next run continues. */
async function purgeInvites(db: Db): Promise<number> {
  const { data: inv, error } = await db.from('holler_request_invites').select('request_id').limit(500);
  if (error) throw new Error(error.message);
  const ids = [...new Set(((inv ?? []) as { request_id: string }[]).map((i) => i.request_id))];
  if (ids.length === 0) return 0;
  const { data: gone, error: gErr } = await db.from('holler_requests').select('id').in('id', ids).not('purged_at', 'is', null);
  if (gErr) throw new Error(gErr.message);
  const wiped = ((gone ?? []) as { id: string }[]).map((g) => g.id);
  if (wiped.length === 0) return 0;
  const { data: del, error: dErr } = await db.from('holler_request_invites').delete().in('request_id', wiped).select('id');
  if (dErr) throw new Error(dErr.message);
  return (del ?? []).length;
}
