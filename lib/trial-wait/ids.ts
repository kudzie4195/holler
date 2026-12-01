import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingTable } from './state';

/**
 * Round 38: which of these members are waiting (a holler_trial_waiting row with started_at null), read in chunks of 100. A missing table
 * (migration 0044 not applied) means nobody is waiting. Any other read failure THROWS: the caller must not send a trial email to a member it
 * could not rule out (the lifecycle run then stops and the next hourly run tries again).
 */
export async function waitingUserIds(db: Pick<SupabaseClient, 'from'>, userIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < userIds.length; i += 100) {
    const { data, error } = await db.from('holler_trial_waiting').select('user_id').in('user_id', userIds.slice(i, i + 100)).is('started_at', null);
    if (error) {
      if (isMissingTable(error)) return out;
      throw new Error(`waiting ids: ${error.code ?? 'read failed'}`);
    }
    for (const r of (data ?? []) as { user_id: string }[]) out.add(r.user_id);
  }
  return out;
}
