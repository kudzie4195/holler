'use server';

import { refresh } from 'next/cache';
import { feedbackOwnerGate } from '@/lib/site-feedback/owner-gate';

/**
 * Round 49: "Mark handled" on one feedback answer. Asks the owner gate (HOLLER_FEEDBACK_WIDGET on and the signed-in id equals
 * HOLLER_OWNER_USER_ID) before it builds a database client; anyone else changes nothing. A plain form action, so it works without
 * JavaScript; the page is refreshed after.
 */
export async function markHandledAction(form: FormData): Promise<void> {
  if (!(await feedbackOwnerGate()).ok) return;
  const id = Number(form.get('id'));
  const [{ createAdminClient }, { markFeedbackHandled }] = await Promise.all([import('@/lib/supabase/admin'), import('@/lib/site-feedback/service')]);
  await markFeedbackHandled(createAdminClient(), id, new Date());
  refresh();
}
