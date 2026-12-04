import type { Limit } from '@/lib/auth/limits';
import { LIMITS } from '@/lib/auth/limits';
import { tradeLabel } from '@/lib/check/trades';
import { APP_CHOICES, OTHER_TRADE, parseFeedback, type AppChoice, type FeedbackError } from './model';
import { checkFormToken } from './token';

/**
 * Round 49: the site feedback form's server side. Logic over injected dependencies, so the tests run without a database. Table:
 * holler_feedback (supabase/migrations/0048_holler_feedback.sql, service role only).
 *
 * Spam: a hidden "website" field that a person never fills (filled: the answer is "thank you" and nothing is stored), a signed time token
 * (sent sooner than MIN_FORM_SECONDS after the form was handed out: refused), the per-IP and per-member limits of lib/auth/limits.ts (the
 * same keyed-hash counter as the interest form), and the same-origin check in the route. The IP is used only by the limiter, never stored.
 */
export const FEEDBACK_TABLE = 'holler_feedback';
/** Email and message are wiped this many days after the answer came in (lib/site-feedback/service.ts purgeOldFeedback). */
export const FEEDBACK_RETENTION_DAYS = 365;
const DAY_MS = 86_400_000;

type DbError = { code?: string; message?: string } | null;

/** The slice of the Supabase client this module uses. */
export interface FeedbackDb {
  from(table: string): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: DbError }>;
  };
}

export interface FeedbackDeps {
  db: FeedbackDb;
  hit: (limits: Limit[]) => Promise<'allowed' | 'limited' | 'error'>;
}

export interface SubmitInput {
  fields: Record<string, unknown>;
  userId: string | null;
  ip: string;
  now: number;
}

export type SubmitCode = 'ok' | FeedbackError;

export async function submitFeedback(deps: FeedbackDeps, input: SubmitInput): Promise<{ code: SubmitCode; stored: boolean }> {
  // A filled honeypot is a bot: it gets the same answer as a person and nothing is written or counted.
  if (typeof input.fields.website === 'string' && input.fields.website.trim() !== '') return { code: 'ok', stored: false };
  const tok = checkFormToken(input.fields.t, input.now);
  if (tok === 'fast') return { code: 'fast', stored: false };
  if (tok === 'bad') return { code: 'failed', stored: false };
  const parsed = parseFeedback(input.fields, { userId: input.userId });
  if (!parsed.ok) return { code: parsed.error, stored: false };
  const h = await deps.hit([input.userId ? LIMITS.feedbackUser(input.userId) : LIMITS.feedbackIp(input.ip)]);
  if (h === 'limited') return { code: 'limited', stored: false };
  if (h === 'error') return { code: 'failed', stored: false };
  const { error } = await deps.db.from(FEEDBACK_TABLE).insert({ ...parsed.row });
  return error ? { code: 'failed', stored: false } : { code: 'ok', stored: true };
}

// ---- owner view, health line, housekeeping (service-role client) ------------------------------------------------------------------

export interface FeedbackListRow {
  id: number;
  created_at: string;
  user_id: string | null;
  lang: string;
  page_path: string;
  missing_trade: string | null;
  missing_trade_other: string | null;
  app_choice: string | null;
  place: string | null;
  message: string | null;
  email: string | null;
  handled_at: string | null;
}

/** Rows read for the counts (newest first). The owner page counts at most this many answers. */
export const COUNT_ROWS = 5000;
/** Latest answers listed on the owner page. */
export const LATEST_ROWS = 50;

export interface FeedbackSummary {
  total: number;
  unhandled: number;
  /** Capped: more rows than COUNT_ROWS exist and the counts are of the newest ones. */
  capped: boolean;
  trades: { trade: string; label: string; n: number }[];
  /** The "Other" answers' own words, newest first, at most 30. */
  otherTrades: string[];
  apps: { choice: AppChoice; n: number }[];
  latest: FeedbackListRow[];
}

/** Pure counts over read rows (newest first). */
export function summarizeFeedback(rows: readonly FeedbackListRow[], capped = false): FeedbackSummary {
  const byTrade = new Map<string, number>();
  const byApp = new Map<AppChoice, number>();
  for (const r of rows) {
    if (r.missing_trade) byTrade.set(r.missing_trade, (byTrade.get(r.missing_trade) ?? 0) + 1);
    if (r.app_choice && (APP_CHOICES as readonly string[]).includes(r.app_choice)) byApp.set(r.app_choice as AppChoice, (byApp.get(r.app_choice as AppChoice) ?? 0) + 1);
  }
  return {
    total: rows.length,
    unhandled: rows.filter((r) => !r.handled_at).length,
    capped,
    trades: [...byTrade]
      .map(([trade, n]) => ({ trade, n, label: trade === OTHER_TRADE ? 'Other' : tradeLabel(trade, 'en') }))
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)),
    otherTrades: rows.map((r) => r.missing_trade_other).filter((x): x is string => !!x).slice(0, 30),
    apps: APP_CHOICES.map((choice) => ({ choice, n: byApp.get(choice) ?? 0 })),
    latest: rows.slice(0, LATEST_ROWS),
  };
}

const LIST_COLUMNS = 'id, created_at, user_id, lang, page_path, missing_trade, missing_trade_other, app_choice, place, message, email, handled_at';

// The admin client is typed loosely here: the reads chain filters the narrow FeedbackDb does not describe.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = { from(table: string): any };

/** The owner page's data, or null when the table cannot be read (before migration 0048). */
export async function loadFeedbackSummary(db: AnyDb): Promise<FeedbackSummary | null> {
  try {
    const { data, error } = await db.from(FEEDBACK_TABLE).select(LIST_COLUMNS).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(COUNT_ROWS + 1);
    if (error || !Array.isArray(data)) return null;
    const rows = data as FeedbackListRow[];
    return summarizeFeedback(rows.slice(0, COUNT_ROWS), rows.length > COUNT_ROWS);
  } catch {
    return null;
  }
}

/** Marks one answer handled (once; a second press changes nothing). */
export async function markFeedbackHandled(db: AnyDb, id: number, now: Date): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  try {
    const { error } = await db.from(FEEDBACK_TABLE).update({ handled_at: now.toISOString() }).eq('id', id).is('handled_at', null);
    return !error;
  } catch {
    return false;
  }
}

/**
 * The daily health email's line: "Feedback: N new (top missing trade: X)". New = answers that came in during the 24 hours before `now`.
 * The top trade is the most named one among them ("none" when none named a trade; ties go to the label first in the alphabet).
 */
export function feedbackLineFrom(rows: readonly { missing_trade: string | null }[]): string {
  const counts = new Map<string, number>();
  for (const r of rows) if (r.missing_trade) counts.set(r.missing_trade, (counts.get(r.missing_trade) ?? 0) + 1);
  const top = [...counts]
    .map(([trade, n]) => ({ n, label: trade === OTHER_TRADE ? 'Other' : tradeLabel(trade, 'en') }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))[0];
  return `Feedback: ${rows.length} new (top missing trade: ${top ? top.label : 'none'})`;
}

export async function loadFeedbackLine(db: AnyDb, now: Date): Promise<string> {
  try {
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    const { data, error } = await db.from(FEEDBACK_TABLE).select('missing_trade').gte('created_at', since).limit(10000);
    if (error || !Array.isArray(data)) return 'Feedback: could not be read (has migration 0048 been run?)';
    return feedbackLineFrom(data as { missing_trade: string | null }[]);
  } catch {
    return 'Feedback: could not be read (has migration 0048 been run?)';
  }
}

/**
 * Does holler_feedback exist yet (migration 0048)? Asked of the REST API's own table list (the OpenAPI description at /rest/v1/, a plain
 * 200 either way), so the daily wipe never sends a query that fails, and logs nothing, before 0048 is run (review P2-6). False on any
 * failure or missing configuration.
 */
export async function feedbackTableExists(
  cfg: { url?: string; key?: string } = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY },
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!cfg.url || !cfg.key) return false;
  try {
    const res = await fetchImpl(`${cfg.url.replace(/\/$/, '')}/rest/v1/`, {
      headers: { apikey: cfg.key, authorization: `Bearer ${cfg.key}`, accept: 'application/openapi+json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { paths?: Record<string, unknown>; definitions?: Record<string, unknown> };
    return !!(body.paths && `/${FEEDBACK_TABLE}` in body.paths) || !!(body.definitions && FEEDBACK_TABLE in body.definitions);
  } catch {
    return false;
  }
}

/**
 * Is the daily wipe due in this lifecycle run? The 04:xx UTC run, never a dry one; while the switch is on the table exists (0048 is its
 * first step), while it is off only once feedbackTableExists says so. `exists` is called only when it decides.
 */
export async function feedbackPurgeDue(o: { dry: boolean; now: Date; on: boolean; exists: () => Promise<boolean> }): Promise<boolean> {
  if (o.dry || o.now.getUTCHours() !== 4) return false;
  return o.on || (await o.exists());
}

/**
 * Housekeeping: email and message wiped from answers older than FEEDBACK_RETENTION_DAYS (the rest of the row, with no email and no free
 * text, stays for the counts). Run once a day by the lifecycle cron whatever the switch says, as the /check log prune is, but only once
 * feedbackTableExists says the table is there (before 0048: a no-op, no failing query). True when the update ran.
 */
export async function purgeOldFeedback(db: AnyDb, now: Date = new Date(), days: number = FEEDBACK_RETENTION_DAYS): Promise<boolean> {
  try {
    const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
    const { error } = await db
      .from(FEEDBACK_TABLE)
      .update({ email: null, message: null })
      .lt('created_at', cutoff)
      .or('email.not.is.null,message.not.is.null');
    return !error;
  } catch {
    return false;
  }
}
