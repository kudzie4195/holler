/**
 * Round 44 (HOLLER_ACT_ON_CARD): the one outcome question ("How did it go?") and the "I'm on it" time, stored in holler_act_outcomes
 * (migration 0046, one row per member per match). Writes use the service-role client and are made only after the caller has checked that
 * the match is the member's own (app/app/actions.ts with the member's RLS client) or holds a signed link (app/api/act/outcome).
 *
 * "Got the job" is also written to the existing feedback table (holler_signal_feedback: led_to_work, with the amount when one is given), so
 * the owner's conversion view keeps counting jobs, and an answer with no amount never erases an amount stored earlier (review P2-4). When
 * the member takes "Got the job" back (a later answer from the card that is not a job), that led_to_work row is deleted, so a retracted job
 * stops counting (review 2 item 2). It is deleted rather than moved back to useful, which would re-open the old "Did you get work?" ask
 * if the switch were ever turned off (review P1-1).
 *
 * Every function here fails soft: before 0046 a read gives nothing and a write says 'not_ready'. Nothing throws.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { JOB_VALUE_MAX, JOB_VALUE_MIN } from '@/lib/feedback/types';

type Db = Pick<SupabaseClient, 'from'>;

export const ACT_TABLE = 'holler_act_outcomes';
export const ACT_OUTCOMES = ['job', 'quote', 'no_luck'] as const;
export type ActOutcome = (typeof ACT_OUTCOMES)[number];

export interface ActState {
  outcome: ActOutcome;
  /** Whole dollars, only with 'job'. */
  valueUsd: number | null;
}

export function isActOutcome(v: unknown): v is ActOutcome {
  return typeof v === 'string' && (ACT_OUTCOMES as readonly string[]).includes(v);
}

export function isActValue(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= JOB_VALUE_MIN && v <= JOB_VALUE_MAX;
}

/** A Postgres or PostgREST error that means migration 0046 is not applied (no table, or a column it adds). */
export function actTableMissing(e: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!e) return false;
  return e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703' || /holler_act_outcomes|does not exist|could not find|schema cache/i.test(e.message ?? '');
}

/**
 * Stamps "I'm on it" now for the member's match (a second tap moves the time). dueOn: a bid's due day (YYYY-MM-DD), so the follow-up can find
 * bids by due day without reading every saved match. True when written.
 */
export async function markOnIt(admin: Db, a: { userId: string; matchId: number; signalId: number; now: Date; dueOn?: string | null }): Promise<boolean> {
  try {
    const due = typeof a.dueOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.dueOn) ? a.dueOn : null;
    const { error } = await admin
      .from(ACT_TABLE)
      .upsert({ user_id: a.userId, match_id: a.matchId, signal_id: a.signalId, on_it_at: a.now.toISOString(), due_on: due }, { onConflict: 'user_id,match_id' });
    return !error;
  } catch {
    return false;
  }
}

export type SaveOutcomeResult = 'recorded' | 'already' | 'none' | 'invalid' | 'not_ready' | 'failed';

/**
 * Saves the member's answer for one match.
 *  - replace true (the card): a new answer replaces the old one; the same answer again changes nothing that matters (idempotent).
 *  - replace false (the email link): the first answer stands; any later one is 'already'. A link for a match with no row (never asked,
 *    or deleted) is 'none'.
 * signalId: the match's record; for the email path it is read from the row the follow-up created.
 */
export async function saveOutcome(
  admin: Db,
  a: { userId: string; matchId: number; signalId?: number | null; outcome: unknown; valueUsd?: unknown; via: 'feed' | 'email'; now: Date; replace: boolean },
): Promise<SaveOutcomeResult> {
  if (!a.userId || !Number.isSafeInteger(a.matchId) || a.matchId <= 0 || !isActOutcome(a.outcome)) return 'invalid';
  const raw = a.valueUsd;
  if (raw !== undefined && raw !== null && !isActValue(raw)) return 'invalid';
  const valueUsd = a.outcome === 'job' && typeof raw === 'number' ? raw : null;
  try {
    const cur = await admin.from(ACT_TABLE).select('signal_id, outcome, value_usd').eq('user_id', a.userId).eq('match_id', a.matchId).limit(1);
    if (cur.error) return actTableMissing(cur.error) ? 'not_ready' : 'failed';
    const row = (Array.isArray(cur.data) ? cur.data[0] : null) as { signal_id?: unknown; outcome?: unknown; value_usd?: unknown } | null;
    const signalId = typeof a.signalId === 'number' ? a.signalId : typeof row?.signal_id === 'number' ? row.signal_id : null;
    if (signalId === null) return 'none';
    const before = isActOutcome(row?.outcome) ? row.outcome : null;
    if (before && !a.replace) return 'already';
    // "Got the job" with no amount keeps an amount given earlier; any other answer carries none (the table allows one with a job only).
    const value = a.outcome === 'job' ? (valueUsd !== null ? { value_usd: valueUsd } : {}) : { value_usd: null };
    const up = await admin.from(ACT_TABLE).upsert(
      { user_id: a.userId, match_id: a.matchId, signal_id: signalId, outcome: a.outcome, ...value, answered_at: a.now.toISOString(), answered_via: a.via },
      { onConflict: 'user_id,match_id' },
    );
    if (up.error) return actTableMissing(up.error) ? 'not_ready' : 'failed';
    // The existing feedback row (best effort: the answer above is already saved). Only ever towards led_to_work, never away from it.
    try {
      if (a.outcome === 'job') {
        await admin
          .from('holler_signal_feedback')
          .upsert({ user_id: a.userId, signal_id: signalId, verdict: 'led_to_work', ...(valueUsd !== null ? { job_value_usd: valueUsd } : {}) }, { onConflict: 'user_id,signal_id' });
      } else if (before === 'job') {
        await admin.from('holler_signal_feedback').delete().eq('user_id', a.userId).eq('signal_id', signalId).eq('verdict', 'led_to_work');
      }
    } catch {
      // the answer stands
    }
    return 'recorded';
  } catch {
    return 'failed';
  }
}

/** The member's own answers for these matches, keyed by match id. Any failure (including no table) is "no answers". */
export async function loadOutcomes(db: Db, userId: string, matchIds: number[]): Promise<Map<number, ActState>> {
  const out = new Map<number, ActState>();
  const ids = matchIds.filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200);
  if (ids.length === 0) return out;
  try {
    const { data, error } = await db.from(ACT_TABLE).select('match_id, outcome, value_usd').eq('user_id', userId).in('match_id', ids);
    if (error || !Array.isArray(data)) return out;
    for (const r of data as Array<{ match_id?: unknown; outcome?: unknown; value_usd?: unknown }>) {
      if (typeof r.match_id === 'number' && isActOutcome(r.outcome)) out.set(r.match_id, { outcome: r.outcome, valueUsd: typeof r.value_usd === 'number' ? r.value_usd : null });
    }
  } catch {
    return new Map();
  }
  return out;
}
