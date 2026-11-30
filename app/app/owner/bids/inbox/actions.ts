'use server';

import { inboxServiceDeps as deps } from '@/lib/signals/bid-inbox/owner';
import { dismissDraft, previewDraft, publishDraft, type DismissResult, type DraftFieldsInput } from '@/lib/signals/bid-inbox/service';
import type { QuickAddState } from '../actions';

/**
 * Owner-only server actions of the bid inbox (round 37). Each one asks the inbox gate (owner account, HOLLER_MANUAL_BIDS_ENABLED and
 * HOLLER_BID_INBOX_ENABLED) inside the service before it creates a database client. Publishing is the quick-add publish: a preview first,
 * then a confirm key from that preview, everything checked again. Nothing here runs on its own: only the owner's button posts these.
 */
const str = (v: FormDataEntryValue | null): string => (typeof v === 'string' ? v : '');
const FIELDS = ['url', 'title', 'agency', 'dueDate', 'place', 'solicitationId', 'trade'] as const;

export async function inboxDraftAction(prev: QuickAddState, form: FormData): Promise<QuickAddState> {
  const n = (prev?.n ?? 0) + 1;
  const values = Object.fromEntries(FIELDS.map((k) => [k, str(form.get(k)).slice(0, 600)])) as Record<(typeof FIELDS)[number], string>;
  const fields: DraftFieldsInput = { ...values };
  try {
    const id = str(form.get('inboxId')).slice(0, 20);
    const res = str(form.get('intent')) === 'publish' ? await publishDraft(deps(), id, fields, str(form.get('confirmKey')).slice(0, 100)) : await previewDraft(deps(), id, fields);
    return res.ok && res.step === 'done' ? { ...res, n } : { ...res, values, n };
  } catch {
    return { ok: false, error: 'Something went wrong. Nothing may have been saved; check the matches page before trying again.', values, n };
  }
}

export type DismissState = DismissResult | null;

export async function dismissInboxAction(_prev: DismissState, form: FormData): Promise<DismissState> {
  try {
    return await dismissDraft(deps(), str(form.get('inboxId')).slice(0, 20));
  } catch {
    return { ok: false, error: 'Could not dismiss it. Try again.' };
  }
}
