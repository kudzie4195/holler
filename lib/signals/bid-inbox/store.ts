import type { Db } from '@/lib/signals/store';

/**
 * Database side of the bid inbox (round 37): holler_bid_inbox and holler_bid_inbox_events (migration 0042, service role only). Every
 * function takes the service-role client from the caller and throws on a read or write error, so no caller can mistake a failed read
 * for "nothing there". Nothing here reads holler_signals except recordIdOf (one id lookup after a publish).
 */

export type ParseStatus = 'parsed' | 'partial' | 'unparsed' | 'duplicate' | 'rejected';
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
  'id, received_at, email_key, item_index, from_address, subject, raw_text, matched_source, matched_government, match_status, family, parse_status, state, draft_title, draft_agency, draft_due, draft_url, draft_place, draft_solicitation, dedupe_key, duplicate_of, published_record_id, error';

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

export type InsertOutcome = { ok: true } | { ok: false; conflict: 'email' | 'dedupe' };

export async function insertRows(db: Pick<Db, 'from'>, rows: InboxRowInput[]): Promise<InsertOutcome> {
  if (rows.length === 0) return { ok: true };
  const { error } = await db.from(INBOX_TABLE).insert(rows);
  if (!error) return { ok: true };
  const c = conflictOf(error);
  if (c) return { ok: false, conflict: c };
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

/** E-mails the parsers could not read: the stored text is the only record of them. */
export async function listUnparsed(db: Pick<Db, 'from'>, limit = 50): Promise<InboxRow[]> {
  const { data, error } = await db.from(INBOX_TABLE).select(COLUMNS).eq('state', 'new').eq('parse_status', 'unparsed').order('received_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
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
  const statuses: ParseStatus[] = ['parsed', 'partial', 'unparsed', 'duplicate', 'rejected'];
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

export async function markPublished(db: Pick<Db, 'from'>, id: number, recordId: number | null): Promise<boolean> {
  const { data, error } = await db.from(INBOX_TABLE).update({ state: 'published', published_record_id: recordId }).eq('id', id).eq('state', 'new').select('id');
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
