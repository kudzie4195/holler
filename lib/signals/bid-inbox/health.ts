import { readAllPages, type Db } from '@/lib/signals/store';
import { bidInboxSignupDate, QUIET_DAYS, SILENT_DAYS } from './flag';
import { ALERT_SOURCES } from './sources';
import { EVENTS_TABLE, INBOX_TABLE } from './store';

/**
 * What the owner health e-mail and JSON say about the bid inbox (round 37), so that a broken inbox is visible instead of just quiet:
 *   "bid inbox: N emails waiting, M unparsed[, R rejected][, I info]"
 *                                                        drafts and unreadable e-mails the owner has not dealt with (M counts e-mails the
 *                                                        database refused too), then the items a rule refused (R) and the award,
 *                                                        cancellation and result notices (I), each only when there are some
 *   "alert sources quiet for 21+ days: <names>"          governments whose alerts stopped (or never started)
 *   "webhook failures in the last day: N"                refused signatures, oversize bodies, rate limits, bad payloads, fetch or database errors
 * plus, only when true: no e-mail from any source for a week (the pipe itself), e-mails from no known government, and a read error.
 *
 * "Quiet": a source whose last e-mail is 21 days old or more. A source that has NEVER sent an e-mail counts from the first thing the
 * inbox ever received (an e-mail or a failed request), or from HOLLER_BID_INBOX_SIGNUP_DATE when that is set (the sign-up day). With
 * neither, the line says the clock cannot start yet: it is never left out.
 */

export interface BidInboxHealth {
  status: 'ok' | 'error';
  /** Why the inbox could not be read (migration 0042 not run, database down), or null. */
  error: string | null;
  waiting: number;
  unparsed: number;
  /** Items a rule refused (terms host, outside the area, wrong address ...) that the owner has not dismissed. */
  rejected: number;
  /** Items read as an award, cancellation or result notice that the owner has not dismissed. */
  info: number;
  /** Waiting e-mails from no known government. */
  unmatched: number;
  quietDays: number;
  /** Sources with no e-mail for quietDays or more, by name. Empty with quietClock "unknown": see quietClock. */
  quiet: Array<{ id: string; name: string; lastReceivedAt: string | null; days: number }>;
  /** Where the 21 day clock starts for a source that never sent anything. "unknown": no e-mail yet and no sign-up day. */
  quietClock: 'signup_date' | 'first_activity' | 'unknown';
  lastReceivedAt: string | null;
  /** Days since the last e-mail from any source, or null when none has ever arrived. */
  silentDays: number | null;
  webhookFailures24h: number;
  failureKinds: Record<string, number>;
  /** The e-mail lines, in order. */
  lines: string[];
  /** True when the subject should say so: a read error, a webhook failure, or a silent inbox. */
  attention: boolean;
}

const DAY = 86_400_000;
/** At most this many quiet sources on the one "quiet for 21+ days" line; more are listed below it, QUIET_PER_LINE to a line. */
export const QUIET_ONE_LINE = 8;
const QUIET_PER_LINE = 6;
/** Refused signatures in a day that make the subject say so: one stray probe from the internet does not. */
export const SIGNATURE_ALERT_AT = 5;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const SOURCE_NAMES: ReadonlyMap<string, string> = new Map(ALERT_SOURCES.map((s) => [s.id, `${s.government}, ${s.state}`]));

export interface HealthInput {
  waiting: number;
  unparsed: number;
  rejected?: number;
  info?: number;
  unmatched: number;
  /** Latest e-mail per source id (only sources that ever sent one). */
  lastBySource: Record<string, string>;
  lastAny: string | null;
  firstActivity: string | null;
  failures24h: number;
  failureKinds: Record<string, number>;
  signupDate: Date | null;
  now: Date;
}

const KIND_TEXT: Record<string, string> = {
  bad_signature: 'refused signature',
  too_big: 'too big',
  rate_limited: 'rate limited',
  bad_json: 'bad payload',
  bad_event: 'unusable event',
  fetch_failed: 'body not fetched',
  db_failed: 'database error',
  not_configured: 'secret not set',
};

/** Pure: the report from the numbers. Tested without a database. */
export function planBidInboxHealth(i: HealthInput): BidInboxHealth {
  const nowMs = i.now.getTime();
  const anchorIso = i.signupDate ? i.signupDate.toISOString() : i.firstActivity;
  const quietClock: BidInboxHealth['quietClock'] = i.signupDate ? 'signup_date' : i.firstActivity ? 'first_activity' : 'unknown';
  const quiet: BidInboxHealth['quiet'] = [];
  if (anchorIso !== null || Object.keys(i.lastBySource).length > 0) {
    for (const s of ALERT_SOURCES) {
      const last = i.lastBySource[s.id] ?? null;
      const ref = last ?? anchorIso;
      const t = ref ? Date.parse(ref) : NaN;
      if (!Number.isFinite(t)) continue;
      const days = Math.floor((nowMs - t) / DAY);
      if (days >= QUIET_DAYS) quiet.push({ id: s.id, name: `${s.government}, ${s.state}`, lastReceivedAt: last, days });
    }
    quiet.sort((a, b) => a.name.localeCompare(b.name));
  }
  const lastMs = i.lastAny ? Date.parse(i.lastAny) : NaN;
  const silentDays = Number.isFinite(lastMs) ? Math.max(0, Math.floor((nowMs - lastMs) / DAY)) : null;

  const rejected = i.rejected ?? 0;
  const info = i.info ?? 0;
  const lines = [`bid inbox: ${plural(i.waiting, 'email', 'emails')} waiting, ${i.unparsed} unparsed${rejected > 0 ? `, ${rejected} rejected` : ''}${info > 0 ? `, ${info} info` : ''}`];
  if (i.unmatched > 0) lines.push(`bid inbox: ${plural(i.unmatched, 'waiting email', 'waiting emails')} from no known government (check the sender, add the source)`);
  if (quietClock === 'unknown' && quiet.length === 0) {
    lines.push(`alert sources quiet for ${QUIET_DAYS}+ days: not known yet (no email has arrived, and HOLLER_BID_INBOX_SIGNUP_DATE is not set)`);
  } else {
    // Every quiet source is named. Up to QUIET_ONE_LINE of them stay on the one line; more are listed a few to a line below it, so a first
    // day with all of them quiet is a short block, not one line of 80 names (and nothing is cut: the e-mail never drops a name).
    if (quiet.length <= QUIET_ONE_LINE) lines.push(`alert sources quiet for ${QUIET_DAYS}+ days: ${quiet.length ? quiet.map((q) => q.name).join('; ') : 'none'}`);
    else {
      lines.push(`alert sources quiet for ${QUIET_DAYS}+ days: ${quiet.length} of ${ALERT_SOURCES.length}, all named below`);
      for (let k = 0; k < quiet.length; k += QUIET_PER_LINE) lines.push(`  ${quiet.slice(k, k + QUIET_PER_LINE).map((q) => q.name).join('; ')}`);
    }
  }
  const kinds = Object.entries(i.failureKinds)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${KIND_TEXT[k] ?? k} ${n}`);
  lines.push(`webhook failures in the last day: ${i.failures24h}${kinds.length ? ` (${kinds.join(', ')})` : ''}`);
  const silent = silentDays !== null && silentDays >= SILENT_DAYS;
  // A single unsigned request (a scanner, a wrong URL) is counted in the line but does not change the subject; anything else does.
  const otherFailures = Object.entries(i.failureKinds).filter(([k, n]) => k !== 'bad_signature' && n > 0).reduce((a, [, n]) => a + n, 0) + (Object.keys(i.failureKinds).length === 0 ? i.failures24h : 0);
  if (silent) lines.push(`bid inbox: no email from any source for ${silentDays} days (check the MX record, the Resend webhook and the switch)`);
  return {
    status: 'ok',
    error: null,
    waiting: i.waiting,
    unparsed: i.unparsed,
    rejected,
    info,
    unmatched: i.unmatched,
    quietDays: QUIET_DAYS,
    quiet,
    quietClock,
    lastReceivedAt: i.lastAny,
    silentDays,
    webhookFailures24h: i.failures24h,
    failureKinds: i.failureKinds,
    lines,
    attention: otherFailures > 0 || (i.failureKinds.bad_signature ?? 0) >= SIGNATURE_ALERT_AT || silent,
  };
}

/** The report when the inbox could not be read: the lines say so, and the subject does too. */
export function bidInboxReadError(message: string): BidInboxHealth {
  return {
    status: 'error',
    error: message,
    waiting: 0,
    unparsed: 0,
    rejected: 0,
    info: 0,
    unmatched: 0,
    quietDays: QUIET_DAYS,
    quiet: [],
    quietClock: 'unknown',
    lastReceivedAt: null,
    silentDays: null,
    webhookFailures24h: 0,
    failureKinds: {},
    lines: [`bid inbox: could not be read (${message}). Is migration 0042 run? The switch HOLLER_BID_INBOX_ENABLED is on.`],
    attention: true,
  };
}

async function headCount(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

async function one(q: PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<string | null> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const row = ((data ?? []) as Array<Record<string, string | null>>)[0];
  return row ? (Object.values(row)[0] ?? null) : null;
}

/** Reads the numbers and plans the report. Read only; never throws (a failure becomes the read-error report). */
export async function loadBidInboxHealth(db: Pick<Db, 'from'>, now: Date): Promise<BidInboxHealth> {
  try {
    const head = { count: 'exact' as const, head: true };
    const dayAgo = new Date(now.getTime() - DAY).toISOString();
    const recentSince = new Date(now.getTime() - QUIET_DAYS * DAY).toISOString();
    const open = ['parsed', 'partial', 'unparsed', 'rejected_by_db'];
    const [waiting, unparsed, rejected, info, unmatched, failures24h, lastAny, firstRow, firstEvent] = await Promise.all([
      headCount(db.from(INBOX_TABLE).select('id', head).eq('state', 'new').in('parse_status', open)),
      headCount(db.from(INBOX_TABLE).select('id', head).eq('state', 'new').in('parse_status', ['unparsed', 'rejected_by_db'])),
      headCount(db.from(INBOX_TABLE).select('id', head).eq('state', 'new').eq('parse_status', 'rejected')),
      headCount(db.from(INBOX_TABLE).select('id', head).eq('state', 'new').eq('parse_status', 'info')),
      headCount(db.from(INBOX_TABLE).select('id', head).eq('state', 'new').in('parse_status', open).eq('match_status', 'unmatched')),
      headCount(db.from(EVENTS_TABLE).select('id', head).gte('at', dayAgo)),
      one(db.from(INBOX_TABLE).select('received_at').order('received_at', { ascending: false }).limit(1)),
      one(db.from(INBOX_TABLE).select('received_at').order('received_at', { ascending: true }).limit(1)),
      one(db.from(EVENTS_TABLE).select('at').order('at', { ascending: true }).limit(1)),
    ]);
    const kindRows = failures24h > 0 ? await readAllPages<{ kind: string }>((from, to) => db.from(EVENTS_TABLE).select('kind').gte('at', dayAgo).order('id', { ascending: true }).range(from, to), 8) : [];
    const failureKinds: Record<string, number> = {};
    for (const r of kindRows) failureKinds[r.kind] = (failureKinds[r.kind] ?? 0) + 1;

    // Sources that sent anything in the last QUIET_DAYS are fine; for the others find the last e-mail (if any) one source at a time.
    const recent = await readAllPages<{ matched_source: string | null }>((from, to) => db.from(INBOX_TABLE).select('matched_source').not('matched_source', 'is', null).gte('received_at', recentSince).order('id', { ascending: true }).range(from, to), 20);
    const fresh = new Set(recent.map((r) => r.matched_source).filter((s): s is string => !!s));
    const lastBySource: Record<string, string> = {};
    // A source seen inside the window is not quiet, whatever its exact last time: the quiet list never shows it.
    for (const s of fresh) lastBySource[s] = now.toISOString();
    const others = ALERT_SOURCES.filter((s) => !fresh.has(s.id));
    for (let k = 0; k < others.length; k += 15) {
      await Promise.all(
        others.slice(k, k + 15).map(async (s) => {
          const t = await one(db.from(INBOX_TABLE).select('received_at').eq('matched_source', s.id).order('received_at', { ascending: false }).limit(1));
          if (t) lastBySource[s.id] = t;
        }),
      );
    }
    const firstActivity = [firstRow, firstEvent].filter((x): x is string => !!x).sort()[0] ?? null;
    return planBidInboxHealth({ waiting, unparsed, rejected, info, unmatched, lastBySource, lastAny, firstActivity, failures24h, failureKinds, signupDate: bidInboxSignupDate(), now });
  } catch (e) {
    return bidInboxReadError(e instanceof Error ? e.message.slice(0, 100) : 'read failed');
  }
}
