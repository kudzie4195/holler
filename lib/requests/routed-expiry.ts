import type { SupabaseClient } from '@supabase/supabase-js';
import { renderRanOut } from '@/lib/email/request-emails-v2';
import { parseLang } from '@/lib/i18n';
import { OPEN_DAYS } from './constants';
import type { RequestEmail } from './mailer';
import { ENDED_WIPE, inviteReplyCount, tradeLabelIn } from './service';

/**
 * Round 47 review P1-1 (and Delta 1): the promise "Holler will look for one and email you" (form, live email, status page; shown only
 * with HOLLER_REQUEST_ROUTING on) is kept on every path. A request that went into the owner queue (route_state 'queued' or 'handled':
 * the owner never acted, marked it handled, or invited businesses that did not answer) and runs out with NO reply of either kind gets an
 * honest "your request ran out without a reply" email, then closes at once: email address, description and filtered text wiped (the
 * email says so). Requests the owner closed as no match were emailed then (route_state 'closing' or 'no_match') and never are again.
 *
 * Bounded (review D1-P2-1): at most `batch` requests per run, no new one after `deadlineMs`, and each send is cut off after
 * `sendTimeoutMs`. What is left goes to the next run (the scan cron runs every 15 minutes).
 * Claimed only right before the send (route_notify_attempts n -> n+1, conditional on everything that makes it eligible: still open, still
 * queued or handled, not settled, address still there, and n unchanged), so two runs never both send, a close that lands first wins, and
 * a run killed between the claim and the send leaves a request that the next run tries again. A failed send is tried once more on the
 * next run, then never again: the 30-day housekeeping wipes the address on its normal schedule (purgeEndedRequests). Logged without the
 * address.
 * Also here: a 'closing' request whose close failed after its email went out is closed and wiped (no second email), and invite rows are
 * deleted once their request has been wiped.
 * Run by the scan cron through lib/requests/purge-run.ts, only while HOLLER_REQUESTS_V2 or HOLLER_REQUEST_ROUTING is on. Never throws.
 */

type Db = SupabaseClient;

export interface RoutedDeps {
  db: Db;
  send: (msg: RequestEmail) => Promise<boolean>;
  siteUrl: string;
  now?: () => Date;
}

export interface RoutedOptions {
  /** Most requests looked at per run. */
  batch?: number;
  /** No new request is started after this many ms from the start of the run. */
  deadlineMs?: number;
  /** A send that takes longer counts as failed. */
  sendTimeoutMs?: number;
  /** Clock for the deadline (tests). */
  tick?: () => number;
}

export interface RoutedResult {
  /** "Ran out" emails sent (and those requests closed). */
  notified: number;
  /** Sends that failed or timed out (tried once more next run, then wiped on schedule). */
  failed: number;
  /** Ran out with at least one reply: nothing to send, marked settled. */
  answered: number;
  /** 'closing' requests whose close failed earlier, closed now without a second email. */
  closesRetried: number;
  /** Invite rows deleted with their wiped request. */
  invitesPurged: number;
  /** True when the deadline or the batch stopped the run with work left. */
  more: boolean;
  error: string | null;
}

export const ROUTED_BATCH = 10;
export const ROUTED_DEADLINE_MS = 3_000;
export const ROUTED_SEND_TIMEOUT_MS = 3_000;
/** Sends tried per request: the first, and one retry on the next run. */
export const MAX_NOTIFY_ATTEMPTS = 2;
/** A 'closing' claim older than this is a close that failed (the owner's own action finishes in seconds). */
export const CLOSING_STALE_MS = 10 * 60_000;
/**
 * Invite rows deleted per run at most, oldest first. The read selects only rows whose request is already wiped (an inner join on
 * holler_requests.purged_at), so live rows never use up the batch and every wiped one is reached within a few runs.
 */
export const INVITE_PURGE_BATCH = 500;

interface Candidate {
  id: string;
  trade: string;
  zip: string;
  city: string | null;
  state: string | null;
  email: string | null;
  lang: string | null;
  route_notify_attempts: number | null;
}

/** 'sent', 'failed' (the provider said no, or threw), or 'unknown' (no answer in time: it may still have gone out). */
function withTimeout(p: Promise<boolean>, ms: number): Promise<'sent' | 'failed' | 'unknown'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.then((ok) => (ok ? ('sent' as const) : ('failed' as const))).catch(() => 'failed' as const),
    new Promise<'unknown'>((resolve) => (timer = setTimeout(() => resolve('unknown'), ms))),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function runRoutedExpiry(deps: RoutedDeps, opts: RoutedOptions = {}): Promise<RoutedResult> {
  const out: RoutedResult = { notified: 0, failed: 0, answered: 0, closesRetried: 0, invitesPurged: 0, more: false, error: null };
  const errors: string[] = [];
  const tick = opts.tick ?? (() => Date.now());
  const started = tick();
  const deadline = started + (opts.deadlineMs ?? ROUTED_DEADLINE_MS);
  const batch = opts.batch ?? ROUTED_BATCH;
  const sendTimeout = opts.sendTimeoutMs ?? ROUTED_SEND_TIMEOUT_MS;
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const wipe = { ...ENDED_WIPE, status: 'closed', closed_at: nowIso, purged_at: nowIso, route_state: 'no_match', route_done_at: nowIso };

  try {
    const { data, error } = await deps.db
      .from('holler_requests')
      .select('id, trade, zip, city, state, email, lang, route_notify_attempts')
      .eq('status', 'open')
      .in('route_state', ['queued', 'handled'])
      .lte('expires_at', nowIso)
      .is('route_notified_at', null)
      .lt('route_notify_attempts', MAX_NOTIFY_ATTEMPTS)
      .not('email', 'is', null)
      .order('expires_at', { ascending: true })
      .limit(batch + 1);
    if (error) errors.push(error.message);
    const list = (data ?? []) as Candidate[];
    if (list.length > batch) out.more = true;
    for (const r of list.slice(0, batch)) {
      if (tick() >= deadline) {
        out.more = true;
        break;
      }
      if (!r.email) continue;
      const attempts = typeof r.route_notify_attempts === 'number' ? r.route_notify_attempts : 0;
      const { count: members, error: rErr } = await deps.db.from('holler_request_replies').select('id', { count: 'exact', head: true }).eq('request_id', r.id);
      const invited = await inviteReplyCount(deps.db, r.id);
      if (rErr || invited === null) {
        errors.push(rErr?.message ?? 'invite replies not readable');
        continue;
      }
      // Everything that makes the request eligible, checked again in the same write that claims it (review D1-P2-4).
      const claim = (patch: Record<string, unknown>) =>
        deps.db
          .from('holler_requests')
          .update(patch)
          .eq('id', r.id)
          .eq('status', 'open')
          .in('route_state', ['queued', 'handled'])
          .is('route_notified_at', null)
          .not('email', 'is', null)
          .eq('route_notify_attempts', attempts)
          .select('id');
      if ((members ?? 0) + invited > 0) {
        // It got at least one reply, by email: the resident heard from a business. Nothing to send; settled.
        const { data: done, error: sErr } = await claim({ route_notified_at: nowIso });
        if (sErr) errors.push(sErr.message);
        else if (done && done.length > 0) out.answered += 1;
        continue;
      }
      const { data: won, error: cErr } = await claim({ route_notify_attempts: attempts + 1 });
      if (cErr) {
        errors.push(cErr.message);
        continue;
      }
      if (!won || (won as unknown[]).length === 0) continue; // another run, the owner or the resident got there first
      const lang = parseLang(r.lang);
      const place = r.city && r.state ? `${r.city}, ${r.state}` : (r.city ?? `ZIP ${r.zip}`);
      const mail = renderRanOut({ lang, tradeLabel: tradeLabelIn(lang, r.trade), place, openDays: OPEN_DAYS, requestUrl: `${deps.siteUrl}${lang === 'es' ? '/es/request' : '/request'}` });
      const sent = await withTimeout(deps.send({ to: r.email, subject: mail.subject, html: mail.html, text: mail.text }), sendTimeout);
      const stamp = () => deps.db.from('holler_requests').update({ route_notified_at: nowIso }).eq('id', r.id).is('route_notified_at', null);
      if (sent === 'unknown') {
        // It may have gone out: never send again (review D2-P2-2). Settled now; the address is wiped on schedule.
        out.failed += 1;
        const { error: tErr } = await stamp();
        if (tErr) errors.push(tErr.message);
        console.error('[requests] ran-out email send timed out; not retried, the address is wiped on schedule');
        continue;
      }
      if (sent === 'failed') {
        out.failed += 1;
        console.error(
          attempts + 1 < MAX_NOTIFY_ATTEMPTS
            ? '[requests] ran-out email not sent; tried again on the next run'
            : '[requests] ran-out email not sent twice; the address is wiped on schedule',
        );
        continue;
      }
      out.notified += 1;
      // The email says the request is closed and the address deleted: make it true now. Settled in the same write; if that write fails,
      // settled on its own, so the next run can never send again (review D2-P2-1). The wipe then happens on schedule.
      const { error: wErr } = await deps.db.from('holler_requests').update({ ...wipe, route_notified_at: nowIso }).eq('id', r.id).eq('status', 'open');
      if (wErr) {
        errors.push(wErr.message);
        const { error: tErr } = await stamp();
        if (tErr) {
          errors.push(tErr.message);
          console.error('[requests] ran-out email sent but the request could not be marked; it may be emailed once more');
        }
      }
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }

  // A close-as-no-match whose email went out but whose close failed: close and wipe it now, no second email (review D1-P2-6).
  try {
    if (tick() < deadline) {
      const stale = new Date(now.getTime() - CLOSING_STALE_MS).toISOString();
      const { data, error } = await deps.db
        .from('holler_requests')
        .update(wipe)
        .eq('route_state', 'closing')
        .in('status', ['open', 'pending'])
        .lt('route_done_at', stale)
        .select('id');
      if (error) errors.push(error.message);
      else out.closesRetried = (data ?? []).length;
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }

  try {
    if (tick() < deadline) out.invitesPurged = await purgeInvites(deps.db);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  out.error = errors.length ? errors.join('; ').slice(0, 300) : null;
  return out;
}

/**
 * Deletes the invite rows of requests whose personal data has been wiped (purged_at set). One read selects exactly those rows (inner join
 * on the request, filtered on purged_at, oldest first, at most `limit`), then they are deleted by id. Invite rows of a live request are
 * never read or touched. Review D2-P2-3.
 */
export async function purgeInvites(db: Db, limit: number = INVITE_PURGE_BATCH): Promise<number> {
  const { data, error } = await db
    .from('holler_request_invites')
    .select('id, created_at, holler_requests!inner(purged_at)')
    .not('holler_requests.purged_at', 'is', null)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);
  const ids = ((data ?? []) as { id: number }[]).map((r) => r.id);
  if (ids.length === 0) return 0;
  const { data: del, error: dErr } = await db.from('holler_request_invites').delete().in('id', ids).select('id');
  if (dErr) throw new Error(dErr.message);
  return (del ?? []).length;
}
