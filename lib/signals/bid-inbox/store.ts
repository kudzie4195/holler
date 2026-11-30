import type { Db } from '@/lib/signals/store';
import type { AuthResult } from './auth';
import { clip, stripLoneSurrogates } from './text';

/**
 * Database side of the bid inbox (round 37): holler_bid_inbox and holler_bid_inbox_events (migration 0042, service role only). Every
 * function takes the service-role client from the caller and throws on a read or write error, so no caller can mistake a failed read
 * for "nothing there". Nothing here reads holler_signals except recordIdOf (one id lookup after a publish).
 */

/**
 * parsed = ready, partial = needs check or edit, unparsed = nothing readable, duplicate = same link as an earlier e-mail, rejected = a rule
 * refuses it, info = an award, cancellation or result notice, rejected_by_db = the database refused the e-mail's rows, so only its text
 * is kept (lib/signals/bid-inbox/ingest.ts).
 */
export type ParseStatus = 'parsed' | 'partial' | 'unparsed' | 'duplicate' | 'rejected' | 'info' | 'rejected_by_db';
export const PARSE_STATUSES: readonly ParseStatus[] = ['parsed', 'partial', 'unparsed', 'duplicate', 'rejected', 'info', 'rejected_by_db'];
export type DraftState = 'new' | 'published' | 'dismissed';
export type MatchStatus = 'matched' | 'ambiguous' | 'unmatched';

export interface InboxRowInput {
  email_key: string;
  item_index: number;
  from_address: string | null;
  subject: string | null;
  raw_text: string | null;
  matched_source: string | null;
  matched_government: string | null;
  match_status: MatchStatus;
  family: string | null;
  parse_status: ParseStatus;
  /** SPF, DKIM and DMARC of the e-mail: pass, fail or unknown (not available). */
  auth_result: AuthResult;
  draft_title: string | null;
  draft_agency: string | null;
  draft_due: string | null;
  draft_url: string | null;
  draft_place: string | null;
  draft_solicitation: string | null;
  dedupe_key: string | null;
  duplicate_of: number | null;
  error: string | null;
}

export interface InboxRow extends InboxRowInput {
  id: number;
  received_at: string;
  state: DraftState;
  published_record_id: number | null;
}

export const INBOX_TABLE = 'holler_bid_inbox';
export const EVENTS_TABLE = 'holler_bid_inbox_events';
const COLUMNS =
  'id, received_at, email_key, item_index, from_address, subject, raw_text, matched_source, matched_government, match_status, family, parse_status, auth_result, state, draft_title, draft_agency, draft_due, draft_url, draft_place, draft_solicitation, dedupe_key, duplicate_of, published_record_id, error';

export type FailureKind = 'bad_signature' | 'too_big' | 'rate_limited' | 'bad_json' | 'fetch_failed' | 'db_failed' | 'not_configured' | 'bad_event';

/** What an error from an insert means: the same e-mail again, the same bid again, or something else. */
export function conflictOf(error: { code?: string; message?: string } | null): 'email' | 'dedupe' | null {
  if (!error || error.code !== '23505') return null;
  return /dedupe/i.test(error.message ?? '') ? 'dedupe' : 'email';
}

export async function rowsForEmail(db: Pick<Db, 'from'>, emailKey: string): Promise<Array<Pick<InboxRow, 'id' | 'item_index' | 'parse_status' | 'error'>>> {
  const { data, error } = await db.from(INBOX_TABLE).select('id, item_index, parse_status, error').eq('email_key', emailKey).limit(50);
  if (error) throw new Error('bid inbox read failed');
  return (data ?? []) as Array<Pick<InboxRow, 'id' | 'item_index' | 'parse_status' | 'error'>>;
}

export async function deleteEmailRows(db: Pick<Db, 'from'>, emailKey: string): Promise<void> {
  const { error } = await db.from(INBOX_TABLE).delete().eq('email_key', emailKey);
  if (error) throw new Error('bid inbox delete failed');
}

/** The id of the earlier row for each bid key (any state, so a dismissed or published bid still makes a new e-mail a duplicate). */
export async function findDedupe(db: Pick<Db, 'from'>, keys: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const uniq = [...new Set(keys)];
  for (let i = 0; i < uniq.length; i += 50) {
    const { data, error } = await db.from(INBOX_TABLE).select('id, dedupe_key').in('dedupe_key', uniq.slice(i, i + 50)).neq('parse_status', 'duplicate');
    if (error) throw new Error('bid inbox read failed');
    for (const r of (data ?? []) as Array<{ id: number; dedupe_key: string | null }>) if (r.dedupe_key && !out.has(r.dedupe_key)) out.set(r.dedupe_key, r.id);
  }
  return out;
}

export type InsertOutcome =
  | { ok: true }
  | { ok: false; conflict: 'email' | 'dedupe' }
  /** The database refused the data itself (a CHECK, a bad character, a type): SQLSTATE class 22 or 23 other than a unique conflict. */
  | { ok: false; conflict: 'data'; code: string; message: string };

/**
 * The limits of holler_bid_inbox's CHECK constraints (migration 0042), counted in characters. Every row is clamped to them before it is
 * inserted, so a long link, a long domain or a stray control character can never make the database refuse an e-mail.
 */
export const DB_LIMITS = { from_address: 255, subject: 320, raw_text: 20_100, error: 1200, draft_title: 300, draft_agency: 200, draft_due: 40, draft_url: 600, draft_place: 80, draft_solicitation: 80, key: 200 } as const;

const dbText = (v: string | null, max: number): string | null => {
  if (v === null || v === undefined) return null;
  // NUL and lone surrogates are refused by Postgres (text and jsonb); a cut never splits a surrogate pair.
  const t = clip(stripLoneSurrogates(String(v)).replace(/\u0000/g, ''), max);
  return t;
};

/** One row, every text field cut to its CHECK limit and cleaned of what Postgres refuses. A from_address that is not a bare domain becomes null. */
export function clampRow(r: InboxRowInput): InboxRowInput {
  const dom = dbText(r.from_address, 400);
  return {
    ...r,
    email_key: dbText(r.email_key, DB_LIMITS.key) ?? '',
    from_address: dom && dom.length <= DB_LIMITS.from_address && !/[@<> ]/.test(dom) ? dom : null,
    subject: dbText(r.subject, DB_LIMITS.subject),
    raw_text: dbText(r.raw_text, DB_LIMITS.raw_text),
    matched_source: dbText(r.matched_source, 120),
    matched_government: dbText(r.matched_government, 200),
    family: dbText(r.family, 40),
    draft_title: dbText(r.draft_title, DB_LIMITS.draft_title),
    draft_agency: dbText(r.draft_agency, DB_LIMITS.draft_agency),
    draft_due: dbText(r.draft_due, DB_LIMITS.draft_due),
    draft_url: dbText(r.draft_url, DB_LIMITS.draft_url),
    draft_place: dbText(r.draft_place, DB_LIMITS.draft_place),
    draft_solicitation: dbText(r.draft_solicitation, DB_LIMITS.draft_solicitation),
    dedupe_key: dbText(r.dedupe_key, 1000),
    error: dbText(r.error, DB_LIMITS.error),
  };
}

/**
 * Inserts the rows of one e-mail (one statement, so all or none). `replace` upserts on (email_key, item_index): the retry of an e-mail whose
 * body could not be fetched replaces its placeholder row in the same statement that adds the real rows, so nothing is ever deleted first.
 */
export async function insertRows(db: Pick<Db, 'from'>, rows: InboxRowInput[], opts: { replace?: boolean } = {}): Promise<InsertOutcome> {
  if (rows.length === 0) return { ok: true };
  const clamped = rows.map(clampRow);
  const { error } = opts.replace ? await db.from(INBOX_TABLE).upsert(clamped, { onConflict: 'email_key,item_index' }) : await db.from(INBOX_TABLE).insert(clamped);
  if (!error) return { ok: true };
  const c = conflictOf(error);
  if (c) return { ok: false, conflict: c };
  const code = String((error as { code?: string }).code ?? '');
  if (/^(22|23)/.test(code)) return { ok: false, conflict: 'data', code, message: String((error as { message?: string }).message ?? '').slice(0, 160) };
  throw new Error('bid inbox insert failed');
}

/** One failure for the daily health e-mail. Never throws (a failure to record a failure must not change the answer to the provider). */
export async function recordEvent(db: Pick<Db, 'from'>, kind: FailureKind, detail?: string): Promise<boolean> {
  try {
    const { error } = await db.from(EVENTS_TABLE).insert({ kind, detail: detail ? detail.slice(0, 200) : null });
    return !error;
  } catch {
    return false;
  }
}

/** Open drafts (parsed or partial, not yet published or dismissed), newest first. */
export async function listDrafts(db: Pick<Db, 'from'>, limit = 100): Promise<InboxRow[]> {
  const { data, error } = await db.from(INBOX_TABLE).select(COLUMNS).eq('state', 'new').in('parse_status', ['parsed', 'partial']).order('received_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw new Error('bid inbox read failed');
  return (data ?? []) as InboxRow[];
}

/** E-mails the parsers could not read (and those the database refused): the stored text is the only record of them. */
export async function listUnparsed(db: Pick<Db, 'from'>, limit = 50): Promise<InboxRow[]> {
  const { data, error } = await db.from(INBOX_TABLE).select(COLUMNS).eq('state', 'new').in('parse_status', ['unparsed', 'rejected_by_db']).order('received_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw new Error('bid inbox read failed');
  return (data ?? []) as InboxRow[];
}

/** Items a rule refused or that read as an award, cancellation or result notice, with the reason: never drafts, but the owner can read them. */
export async function listSetAside(db: Pick<Db, 'from'>, limit = 50): Promise<InboxRow[]> {
  const { data, error } = await db.from(INBOX_TABLE).select(COLUMNS).eq('state', 'new').in('parse_status', ['rejected', 'info']).order('received_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw new Error('bid inbox read failed');
  return (data ?? []) as InboxRow[];
}

export async function getRow(db: Pick<Db, 'from'>, id: number): Promise<InboxRow | null> {
  const { data, error } = await db.from(INBOX_TABLE).select(COLUMNS).eq('id', id).limit(1);
  if (error) throw new Error('bid inbox read failed');
  return ((data ?? []) as InboxRow[])[0] ?? null;
}

async function count(q: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count: c, error } = await q;
  if (error) throw new Error('bid inbox count failed');
  return c ?? 0;
}

export interface InboxCounts {
  byStatus: Record<ParseStatus, number>;
  published: number;
  dismissed: number;
  unmatched: number;
}

export async function inboxCounts(db: Pick<Db, 'from'>): Promise<InboxCounts> {
  const head = { count: 'exact' as const, head: true };
  const statuses = PARSE_STATUSES;
  const [byStatus, published, dismissed, unmatched] = await Promise.all([
    Promise.all(statuses.map((s) => count(db.from(INBOX_TABLE).select('id', head).eq('parse_status', s)))),
    count(db.from(INBOX_TABLE).select('id', head).eq('state', 'published')),
    count(db.from(INBOX_TABLE).select('id', head).eq('state', 'dismissed')),
    count(db.from(INBOX_TABLE).select('id', head).eq('match_status', 'unmatched')),
  ]);
  return { byStatus: Object.fromEntries(statuses.map((s, i) => [s, byStatus[i]])) as Record<ParseStatus, number>, published, dismissed, unmatched };
}

/** Dismisses a draft that is still new. False when it was not new (already published or dismissed) or does not exist. */
export async function dismissRow(db: Pick<Db, 'from'>, id: number): Promise<boolean> {
  const { data, error } = await db.from(INBOX_TABLE).update({ state: 'dismissed' }).eq('id', id).eq('state', 'new').select('id');
  if (error) throw new Error('bid inbox update failed');
  return ((data ?? []) as unknown[]).length > 0;
}

/**
 * Publishing is claim, publish, finish, so it cannot cross a Dismiss: the claim moves the draft from "new" to "published" in ONE
 * conditional update (only one of a Publish and a Dismiss can win it); a failed publish releases the claim; a successful one records the
 * bid's id. A draft nobody can claim is not published.
 */
export async function claimDraft(db: Pick<Db, 'from'>, id: number): Promise<boolean> {
  const { data, error } = await db.from(INBOX_TABLE).update({ state: 'published', published_record_id: null }).eq('id', id).eq('state', 'new').select('id');
  if (error) throw new Error('bid inbox update failed');
  return ((data ?? []) as unknown[]).length > 0;
}

/** Gives a claimed draft back (the publish did not happen). Only a draft still published with no record id is released. */
export async function releaseDraft(db: Pick<Db, 'from'>, id: number): Promise<boolean> {
  const { data, error } = await db.from(INBOX_TABLE).update({ state: 'new' }).eq('id', id).eq('state', 'published').is('published_record_id', null).select('id');
  if (error) throw new Error('bid inbox update failed');
  return ((data ?? []) as unknown[]).length > 0;
}

/** Records the id of the bid record on a claimed draft. */
export async function finishDraft(db: Pick<Db, 'from'>, id: number, recordId: number | null): Promise<boolean> {
  const { data, error } = await db.from(INBOX_TABLE).update({ published_record_id: recordId }).eq('id', id).eq('state', 'published').select('id');
  if (error) throw new Error('bid inbox update failed');
  return ((data ?? []) as unknown[]).length > 0;
}

/** The id of the published bid record, by the external id quick add gave it. Null when not found. */
export async function recordIdOf(db: Pick<Db, 'from'>, source: string, externalId: string): Promise<number | null> {
  const { data, error } = await db.from('holler_signals').select('id').eq('source', source).eq('external_id', externalId).limit(1);
  if (error) throw new Error('record read failed');
  const id = ((data ?? []) as Array<{ id: number }>)[0]?.id;
  return typeof id === 'number' ? id : null;
}
