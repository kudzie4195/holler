import type { ManualBidFields } from '@/lib/signals/manual-bids/record';
import { MANUAL_BID_SOURCE } from '@/lib/signals/manual-bids/flag';
import { quickAdd, SERVICE_ERROR_TEXT, type QuickAddResult, type ServiceDeps } from '@/lib/signals/manual-bids/service';
import { dismissRow, getRow, inboxCounts, listDrafts, listUnparsed, markPublished, recordIdOf, type InboxCounts, type InboxRow } from './store';

/**
 * The owner actions of the bid inbox (round 37), against the same injected dependencies as quick add (lib/signals/manual-bids/service.ts):
 *  - loadInbox: the open drafts, the unreadable e-mails and the counts. Reads only.
 *  - previewDraft: quick add's own preview of the (possibly edited) fields. Reads only.
 *  - publishDraft: quick add's own two-step publish (a confirm key from the preview, everything checked again), then the draft is marked
 *    published with the record's id. A draft is NEVER published by anything but this call, which only the owner's click reaches.
 *  - dismissDraft: marks a draft dismissed.
 * Each asks the gate first (owner, both switches) and touches no database before it passes. The text of an e-mail is data: it is shown,
 * never run, and no field of it names an action.
 */

export interface DraftView {
  id: number;
  receivedAt: string;
  government: string | null;
  matchStatus: InboxRow['match_status'];
  family: string | null;
  status: 'parsed' | 'partial';
  fromDomain: string | null;
  subject: string | null;
  fields: { url: string; title: string; agency: string; dueDate: string; place: string; solicitationId: string };
  note: string | null;
}

export interface UnreadView {
  id: number;
  receivedAt: string;
  government: string | null;
  fromDomain: string | null;
  subject: string | null;
  text: string | null;
  note: string | null;
}

export interface InboxView {
  drafts: DraftView[];
  unread: UnreadView[];
  counts: InboxCounts;
}

export type LoadResult = { ok: true; view: InboxView } | { ok: false; error: string };

const draftView = (r: InboxRow): DraftView => ({
  id: r.id,
  receivedAt: r.received_at,
  government: r.matched_government,
  matchStatus: r.match_status,
  family: r.family,
  status: r.parse_status === 'parsed' ? 'parsed' : 'partial',
  fromDomain: r.from_address,
  subject: r.subject,
  fields: { url: r.draft_url ?? '', title: r.draft_title ?? '', agency: r.draft_agency ?? '', dueDate: r.draft_due ?? '', place: r.draft_place ?? '', solicitationId: r.draft_solicitation ?? '' },
  note: r.error,
});

const unreadView = (r: InboxRow): UnreadView => ({ id: r.id, receivedAt: r.received_at, government: r.matched_government, fromDomain: r.from_address, subject: r.subject, text: r.raw_text, note: r.error });

export async function loadInbox(deps: ServiceDeps): Promise<LoadResult> {
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: SERVICE_ERROR_TEXT.not_found };
  try {
    const db = deps.db();
    const [drafts, unread, counts] = await Promise.all([listDrafts(db), listUnparsed(db), inboxCounts(db)]);
    return { ok: true, view: { drafts: drafts.map(draftView), unread: unread.map(unreadView), counts } };
  } catch {
    return { ok: false, error: 'Could not read the bid inbox. Is migration 0042 run?' };
  }
}

/** The fields the owner sees in the form: whatever he typed or edited, taken as quick add takes them. */
export type DraftFieldsInput = Pick<ManualBidFields, 'url' | 'title' | 'agency' | 'dueDate' | 'place' | 'solicitationId' | 'trade'>;

const NOT_OPEN = 'This draft was already published or dismissed.';

function idOf(raw: unknown): number | null {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The row, only while it is still a draft waiting for the owner. */
async function openRow(deps: ServiceDeps, rawId: unknown): Promise<{ ok: true; row: InboxRow } | { ok: false; error: string }> {
  const id = idOf(rawId);
  if (id === null) return { ok: false, error: 'Unknown draft.' };
  try {
    const row = await getRow(deps.db(), id);
    if (!row) return { ok: false, error: 'Unknown draft.' };
    if (row.state !== 'new') return { ok: false, error: NOT_OPEN };
    return { ok: true, row };
  } catch {
    return { ok: false, error: SERVICE_ERROR_TEXT.db_failed };
  }
}

/** Quick add's preview of the draft as it stands in the form. Writes nothing. */
export async function previewDraft(deps: ServiceDeps, rawId: unknown, fields: DraftFieldsInput): Promise<QuickAddResult> {
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: SERVICE_ERROR_TEXT.not_found };
  const open = await openRow(deps, rawId);
  if (!open.ok) return { ok: false, error: open.error };
  return quickAdd(deps, fields);
}

export type PublishDraftResult = QuickAddResult & { marked?: boolean };

/** Publishes through quick add (confirm key required), then marks the draft published. Only the owner's confirmed click gets here. */
export async function publishDraft(deps: ServiceDeps, rawId: unknown, fields: DraftFieldsInput, confirm: string): Promise<PublishDraftResult> {
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: SERVICE_ERROR_TEXT.not_found };
  const open = await openRow(deps, rawId);
  if (!open.ok) return { ok: false, error: open.error };
  if (!confirm) return { ok: false, error: 'Preview the draft first, then publish it.', field: 'changed' };
  const res = await quickAdd(deps, fields, confirm);
  if (!res.ok || res.step !== 'done') return res;
  let marked = false;
  try {
    const db = deps.db();
    const recordId = await recordIdOf(db, MANUAL_BID_SOURCE, res.externalId).catch(() => null);
    marked = await markPublished(db, open.row.id, recordId);
  } catch {
    marked = false;
  }
  return { ...res, marked, ...(marked ? {} : { note: `${res.note ? `${res.note} ` : ''}Published, but the draft could not be marked: dismiss it by hand.` }) };
}

export type DismissResult = { ok: true } | { ok: false; error: string };

export async function dismissDraft(deps: ServiceDeps, rawId: unknown): Promise<DismissResult> {
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: SERVICE_ERROR_TEXT.not_found };
  const id = idOf(rawId);
  if (id === null) return { ok: false, error: 'Unknown draft.' };
  try {
    return (await dismissRow(deps.db(), id)) ? { ok: true } : { ok: false, error: NOT_OPEN };
  } catch {
    return { ok: false, error: SERVICE_ERROR_TEXT.db_failed };
  }
}
