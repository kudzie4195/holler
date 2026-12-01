import type { SupabaseClient } from '@supabase/supabase-js';
import type { Coverage } from './cells';
import type { Lang } from '@/lib/i18n';

/**
 * Round 38: the /check outcome log (HOLLER_CHECK_LOG_ENABLED, migration 0043, table holler_check_log).
 *
 * One row per /check answer (web, English and Spanish) and per sign-up coverage line: the time, the trade, the 5-digit ZIP, the measured centre
 * (the metro or cell id, null when none is near), the verdict, the language and where the answer was given. NO IP address, user agent, email,
 * name, cookie or session id is stored. That is not the same as "cannot be matched": the time is rounded to the hour, but a row from the
 * sign-up coverage line (surface 'signup') carries a trade and a ZIP that a member then saves on their profile, so it could be matched to a
 * sign-up by trade, ZIP and hour. The table is service role only, rows are deleted after 180 days, and nothing in the app does that matching.
 *
 * "Did the visitor go on to start sign-up": the sign-up button on a /check answer carries `ck=<check id>`, a random 32-character id made for that
 * one answer and stored only on its own row. When the sign-up page opens with a valid id, that row gets signup_started_at. The id is
 * made fresh for every answer and is in no cookie and no account, so it ties an answer to the sign-up page it led to. It is in the sign-up URL, so
 * it also sits in the host's request logs next to the network address, which is outside this table.
 *
 * The write is fire-and-forget and can never break or slow /check: callers run it in after(); it never throws, waits at most
 * LOG_TIMEOUT_MS, drops writes above a per-minute budget and counts every failure in checkLogStats instead of reporting it.
 */

/** The verdict words. 'outside': no local source for the ZIP at all. 'no_data': served, but no measured centre is near, so the cell was never counted. */
export type CheckVerdict = 'live' | 'limited' | 'storm' | 'waitlist' | 'outside' | 'no_data';
export const CHECK_VERDICTS: readonly CheckVerdict[] = ['live', 'limited', 'storm', 'waitlist', 'outside', 'no_data'];
export const NOT_LIVE_VERDICTS: readonly CheckVerdict[] = ['limited', 'storm', 'waitlist', 'outside', 'no_data'];
export type CheckSurface = 'check' | 'signup';

/** The verdict of one coverage answer, from the same Coverage object every page asks (lib/check/cells.ts coverageFor). */
export function checkVerdictOf(c: Pick<Coverage, 'state' | 'storm' | 'measured'>, served: boolean): CheckVerdict {
  if (!served) return 'outside';
  if (c.state === 'live') return 'live';
  if (c.state === 'waitlist') return 'waitlist';
  if (c.storm) return 'storm';
  return c.measured ? 'limited' : 'no_data';
}

export interface CheckLogInput {
  trade: string;
  zip: string;
  verdict: CheckVerdict;
  /** The measured centre id (lib/check/cells.ts Coverage.centre), or null. */
  cell: string | null;
  lang: Lang;
  surface: CheckSurface;
  /** Random id of this answer (newCheckId); only for a web answer that shows the sign-up button. */
  checkId?: string | null;
}

export interface CheckLogRow {
  trade: string;
  zip: string;
  verdict: CheckVerdict;
  cell: string | null;
  lang: Lang;
  surface: CheckSurface;
  check_id: string | null;
  created_at: string;
}

const TRADE_RE = /^[a-z0-9-]{1,40}$/;
const ZIP_RE = /^\d{5}$/;
const CELL_RE = /^[a-z0-9-]{1,40}$/;
const ID_RE = /^[A-Za-z0-9_-]{16,32}$/;

/** A fresh random id for one answer: 32 hex characters, from the platform's secure random source. */
export function newCheckId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '');
}

export function validCheckId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

/** The time is stored rounded DOWN to the hour, so a row cannot be matched to a sign-up by the second. */
export function hourOf(d: Date): string {
  return new Date(Math.floor(d.getTime() / 3_600_000) * 3_600_000).toISOString();
}

/** The row to store, or null when any field is not in its stored shape (a bad value is never written, never coerced). */
export function buildCheckLogRow(i: CheckLogInput, now: Date = new Date()): CheckLogRow | null {
  if (!TRADE_RE.test(i.trade) || !ZIP_RE.test(i.zip)) return null;
  if (!CHECK_VERDICTS.includes(i.verdict)) return null;
  if (i.lang !== 'en' && i.lang !== 'es') return null;
  if (i.surface !== 'check' && i.surface !== 'signup') return null;
  if (i.cell !== null && !CELL_RE.test(i.cell)) return null;
  if (i.checkId != null && !ID_RE.test(i.checkId)) return null;
  return { trade: i.trade, zip: i.zip, verdict: i.verdict, cell: i.cell, lang: i.lang, surface: i.surface, check_id: i.checkId ?? null, created_at: hourOf(now) };
}

/** What the log did in this server instance (counts since it started; a serverless instance is short-lived, so these are samples). */
export const checkLogStats = { written: 0, failed: 0, dropped: 0, deduped: 0, limited: 0, lastErrorCode: null as string | null };

export const LOG_TIMEOUT_MS = 1500;
/** Most writes one server instance makes in a minute. Above it a write is dropped and counted. Keeps a flood of answers from loading the database. */
export const LOG_BUDGET_PER_MIN = 120;
/** The sign-up coverage line asks on every ZIP edit and trade pick: the same answer inside this many seconds is one row. */
export const SIGNUP_DEDUPE_SECONDS = 60;

let budgetWindow = 0;
let budgetUsed = 0;
const recentSignup = new Map<string, number>();

/**
 * Per-caller limit, so one script or bot cannot flood the log and skew the owner's demand view. The caller key (made by the page from the request,
 * lib/check/log-request.ts) lives only in this in-memory map for a minute: it is never written to the database, a log or a header. Per server
 * instance, like the budget above. Past the limit the write is dropped and counted in `limited`.
 */
export const CALLER_ROWS_PER_MIN = 40;
/** Most rows one call of the sign-up coverage action may write (its own trade limit). */
export const MAX_ROWS_PER_CALL = 12;
const callers = new Map<string, { window: number; used: number }>();

/** True when `rows` more rows from this caller fit in the current minute (and takes them). Without a key (unreadable request) nothing is written. */
export function takeCallerRows(key: string | null, rows: number, nowMs: number = Date.now()): boolean {
  if (!key || rows <= 0) return false;
  const w = Math.floor(nowMs / 60_000);
  if (callers.size > 5000) callers.clear();
  const c = callers.get(key);
  if (!c || c.window !== w) {
    callers.set(key, { window: w, used: rows });
    return rows <= CALLER_ROWS_PER_MIN;
  }
  if (c.used + rows > CALLER_ROWS_PER_MIN) {
    checkLogStats.limited++;
    return false;
  }
  c.used += rows;
  return true;
}

/** For tests. */
export function resetCheckLogState(): void {
  budgetWindow = 0;
  budgetUsed = 0;
  recentSignup.clear();
  callers.clear();
  checkLogStats.limited = 0;
  checkLogStats.written = 0;
  checkLogStats.failed = 0;
  checkLogStats.dropped = 0;
  checkLogStats.deduped = 0;
  checkLogStats.lastErrorCode = null;
}

function takeBudget(nowMs: number): boolean {
  const w = Math.floor(nowMs / 60_000);
  if (w !== budgetWindow) {
    budgetWindow = w;
    budgetUsed = 0;
  }
  if (budgetUsed >= LOG_BUDGET_PER_MIN) return false;
  budgetUsed++;
  return true;
}

type Db = Pick<SupabaseClient, 'from'>;

async function adminDb(): Promise<Db> {
  const { createAdminClient } = await import('@/lib/supabase/admin');
  return createAdminClient();
}

async function withTimeout(work: PromiseLike<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, LOG_TIMEOUT_MS);
  });
  await Promise.race([Promise.resolve(work).then(() => undefined), timeout]);
  if (timer) clearTimeout(timer);
}

/**
 * Writes one row. The switch is checked by the CALLER (so a test can call this directly); everything else that can go wrong ends here as a
 * count. Never throws and never waits longer than LOG_TIMEOUT_MS.
 */
export async function writeCheckLog(input: CheckLogInput, opts: { db?: Db; now?: Date } = {}): Promise<void> {
  try {
    const now = opts.now ?? new Date();
    const row = buildCheckLogRow(input, now);
    if (!row) {
      checkLogStats.dropped++;
      return;
    }
    if (input.surface === 'signup') {
      const key = `${row.zip}|${row.trade}|${row.verdict}|${row.lang}`;
      const last = recentSignup.get(key);
      if (last !== undefined && now.getTime() - last < SIGNUP_DEDUPE_SECONDS * 1000) {
        checkLogStats.deduped++;
        return;
      }
      if (recentSignup.size > 500) recentSignup.clear();
      recentSignup.set(key, now.getTime());
    }
    if (!takeBudget(now.getTime())) {
      checkLogStats.dropped++;
      return;
    }
    const db = opts.db ?? (await adminDb());
    await withTimeout(
      Promise.resolve(db.from('holler_check_log').insert(row)).then(
        ({ error }) => {
          if (error) {
            checkLogStats.failed++;
            checkLogStats.lastErrorCode = error.code ?? 'unknown';
          } else checkLogStats.written++;
        },
        (e: unknown) => {
          checkLogStats.failed++;
          checkLogStats.lastErrorCode = e instanceof Error ? e.name : 'unknown';
        },
      ),
    );
  } catch (e) {
    checkLogStats.failed++;
    checkLogStats.lastErrorCode = e instanceof Error ? e.name : 'unknown';
  }
}

/**
 * The sign-up page opened with ?ck=<id>: stamp that answer's row once. A bad id, a missing table or any error is a count, never a throw.
 * The guarded update (signup_started_at is null) means opening the page twice stamps once.
 */
export async function markSignupStarted(checkId: unknown, opts: { db?: Db; now?: Date } = {}): Promise<void> {
  try {
    if (!validCheckId(checkId)) return;
    const now = opts.now ?? new Date();
    if (!takeBudget(now.getTime())) {
      checkLogStats.dropped++;
      return;
    }
    const db = opts.db ?? (await adminDb());
    await withTimeout(
      Promise.resolve(db.from('holler_check_log').update({ signup_started_at: hourOf(now) }).eq('check_id', checkId).is('signup_started_at', null)).then(
        ({ error }) => {
          if (error) {
            checkLogStats.failed++;
            checkLogStats.lastErrorCode = error.code ?? 'unknown';
          }
        },
        () => {
          checkLogStats.failed++;
        },
      ),
    );
  } catch {
    checkLogStats.failed++;
  }
}

/** Deletes rows older than `days` (180 by default). Run by the hourly lifecycle cron at 04:xx UTC while the switch is on. Never throws; returns false on a failure. */
export const CHECK_LOG_RETENTION_DAYS = 180;
export async function pruneCheckLog(opts: { db?: Db; now?: Date; days?: number } = {}): Promise<boolean> {
  try {
    const now = opts.now ?? new Date();
    const cutoff = new Date(now.getTime() - (opts.days ?? CHECK_LOG_RETENTION_DAYS) * 86_400_000).toISOString();
    const db = opts.db ?? (await adminDb());
    const { error } = await db.from('holler_check_log').delete().lt('created_at', cutoff);
    return !error;
  } catch {
    return false;
  }
}
