import type { ManualBidFields } from '@/lib/signals/manual-bids/record';
import { MANUAL_BID_SOURCE } from '@/lib/signals/manual-bids/flag';
import { quickAdd, SERVICE_ERROR_TEXT, type QuickAddResult, type ServiceDeps } from '@/lib/signals/manual-bids/service';
import { claimDraft, dismissRow, finishDraft, getRow, inboxCounts, listDrafts, listSetAside, listUnparsed, recordIdOf, releaseDraft, type InboxCounts, type InboxRow } from './store';

/**
 * The owner actions of the bid inbox (round 37), against the same injected dependencies as quick add (lib/signals/manual-bids/service.ts):
 *  - loadInbox: the open drafts, the unreadable e-mails and the counts. Reads only.
 *  - previewDraft: quick add's own preview of the (possibly edited) fields. Reads only.
 *  - publishDraft: quick add's own two-step publish (a confirm key from the preview, everything checked again). The draft is CLAIMED first
 *    (one conditional update from "new" to "published": a Dismiss that lands at the same moment cannot also win), released again if the
 *    publish does not happen, and given the record's id when it does. A draft is NEVER published by anything but this call, which only the
 *    owner's click reaches.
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
  /** "parsed" is shown as ready, "partial" as needs check. */
  status: 'parsed' | 'partial';
  auth: InboxRow['auth_result'];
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

/** An item a rule refused or that reads as an award, cancellation or result notice: shown with its reason, never a draft. */
export interface SetAsideView extends UnreadView {
  kind: 'rejected' | 'info';
  title: string | null;
  url: string | null;
}

export interface InboxView {
  drafts: DraftView[];
  unread: UnreadView[];
  setAside: SetAsideView[];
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
  auth: r.auth_result,
  fromDomain: r.from_address,
  subject: r.subject,
  fields: { url: r.draft_url ?? '', title: r.draft_title ?? '', agency: r.draft_agency ?? '', dueDate: r.draft_due ?? '', place: r.draft_place ?? '', solicitationId: r.draft_solicitation ?? '' },
  note: r.error,
});

const unreadView = (r: InboxRow): UnreadView => ({ id: r.id, receivedAt: r.received_at, government: r.matched_government, fromDomain: r.from_address, subject: r.subject, text: r.raw_text, note: r.error });
const setAsideView = (r: InboxRow): SetAsideView => ({ ...unreadView(r), kind: r.parse_status === 'info' ? 'info' : 'rejected', title: r.draft_title, url: r.draft_url });

export async function loadInbox(deps: ServiceDeps): Promise<LoadResult> {
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: SERVICE_ERROR_TEXT.not_found };
  try {
    const db = deps.db();
    const [drafts, unread, setAside, counts] = await Promise.all([listDrafts(db), listUnparsed(db), listSetAside(db), inboxCounts(db)]);
    return { ok: true, view: { drafts: drafts.map(draftView), unread: unread.map(unreadView), setAside: setAside.map(setAsideView), counts } };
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

/**
 * Publishes through quick add (confirm key required). Only the owner's confirmed click gets here. The draft is claimed first so a Dismiss
 * cannot slip in between the publish and the mark: whoever wins the claim wins. If quick add refuses or fails, the claim is given back.
 */
export async function publishDraft(deps: ServiceDeps, rawId: unknown, fields: DraftFieldsInput, confirm: string): Promise<PublishDraftResult> {
  const gate = await deps.gate();
  if (!gate.ok) return { ok: false, error: SERVICE_ERROR_TEXT.not_found };
  const open = await openRow(deps, rawId);
  if (!open.ok) return { ok: false, error: open.error };
  if (!confirm) return { ok: false, error: 'Preview the draft first, then publish it.', field: 'changed' };
  let claimed = false;
  try {
    claimed = await claimDraft(deps.db(), open.row.id);
  } catch {
    return { ok: false, error: SERVICE_ERROR_TEXT.db_failed };
  }
  if (!claimed) return { ok: false, error: NOT_OPEN };
  const give_back = async (): Promise<void> => {
    try {
      await releaseDraft(deps.db(), open.row.id);
    } catch {
      /* the draft stays marked published with no record: the page counts it as published; the owner can add the bid by hand */
    }
  };
  let res: QuickAddResult;
  try {
    res = await quickAdd(deps, fields, confirm);
  } catch (e) {
    await give_back();
    throw e;
  }
  if (!res.ok || res.step !== 'done') {
    await give_back();
    return res;
  }
  let marked = false;
  try {
    const db = deps.db();
    const recordId = await recordIdOf(db, MANUAL_BID_SOURCE, res.externalId).catch(() => null);
    marked = await finishDraft(db, open.row.id, recordId);
  } catch {
    marked = false;
  }
  // The draft is already marked published (the claim); only its record id could be missing, and the bid itself is live either way.
  return { ...res, marked, ...(marked ? {} : { note: `${res.note ? `${res.note} ` : ''}Published. The record id could not be saved on the draft; nothing else is needed.` }) };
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
