import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Round 38: reading the waiting state (lib/trial-wait/state.ts has the writes). Kept in its own small file so code that only needs to ask
 * "is this member waiting?" (lib/auth/trial.ts, the checkout route) does not pull in the coverage tables.
 */
export interface WaitingRow {
  user_id: string;
  zip: string;
  trade: string;
  cell: string | null;
  verdict: string;
  signed_up_at: string;
  waiting_since: string;
  welcome_sent_at: string | null;
  started_at: string | null;
  live_sent_at: string | null;
}

export const WAITING_COLUMNS = 'user_id, zip, trade, cell, verdict, signed_up_at, waiting_since, welcome_sent_at, started_at, live_sent_at';

export function isMissingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === '42P01' || err.code === 'PGRST205' || (/holler_trial_waiting/.test(err.message ?? '') && /does not exist|schema cache|not find/i.test(err.message ?? ''));
}

/** The member's waiting row. `null`: none (or the table is not there yet). `'error'`: the read failed for another reason. */
export async function readWaitingRow(db: Pick<SupabaseClient, 'from'>, userId: string): Promise<WaitingRow | null | 'error'> {
  try {
    const { data, error } = await db.from('holler_trial_waiting').select(WAITING_COLUMNS).eq('user_id', userId).maybeSingle();
    if (error) return isMissingTable(error) ? null : 'error';
    return (data as WaitingRow | null) ?? null;
  } catch {
    return 'error';
  }
}

/** True when the member's trial is waiting (a row with started_at null). `'error'` when that could not be read. */
export async function trialWaitingOf(db: Pick<SupabaseClient, 'from'>, userId: string): Promise<boolean | 'error'> {
  const r = await readWaitingRow(db, userId);
  if (r === 'error') return 'error';
  return r !== null && r.started_at === null;
}


/** The placeholder trial end of a waiting member: sign-up plus ten years. Far enough that no trial reader sees an end; never shown. */
export const PLACEHOLDER_DAYS = 3650;
/** A trial end beyond this many days from now is a placeholder (no real trial is longer than TRIAL_MAX_DAYS, 60). */
export const PLACEHOLDER_FLOOR_DAYS = 1000;

export function placeholderEnd(createdAt: string): string {
  return new Date(Date.parse(createdAt) + PLACEHOLDER_DAYS * 86_400_000).toISOString();
}

export function isPlaceholderEnd(trialEndsAt: string | null | undefined, now: Date): boolean {
  const t = typeof trialEndsAt === 'string' ? Date.parse(trialEndsAt) : NaN;
  return Number.isFinite(t) && t > now.getTime() + PLACEHOLDER_FLOOR_DAYS * 86_400_000;
}
