'use server';

import { ownerGate } from '@/lib/signals/manual-bids/owner';
import { createAdminClient } from '@/lib/supabase/admin';
import { runFairfaxUpload, type FairfaxOutcome } from '@/lib/signals/fairfax-upload-service';

/**
 * Round 48: the owner's Fairfax permit CSV. The owner gate and HOLLER_FAIRFAX_UPLOAD_ENABLED are checked inside runFairfaxUpload before a
 * database client exists; anyone else gets "Not found." and nothing is read or written.
 */
const str = (v: FormDataEntryValue | null): string => (typeof v === 'string' ? v : '');

export type FairfaxState = (FairfaxOutcome & { intent: 'check' | 'save' }) | null;

export async function fairfaxUploadAction(_prev: FairfaxState, form: FormData): Promise<FairfaxState> {
  const intent = str(form.get('intent')) === 'save' ? 'save' : 'check';
  try {
    const out = await runFairfaxUpload({ gate: ownerGate, db: () => createAdminClient(), now: () => new Date() }, str(form.get('csv')), intent);
    return { ...out, intent };
  } catch {
    return { ok: false, error: 'db_failed', intent };
  }
}
