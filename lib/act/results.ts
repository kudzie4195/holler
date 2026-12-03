/**
 * Round 44 (HOLLER_ACT_ON_CARD): "Your results this month" in the Monday recap. Counts only what the member reported themselves in
 * holler_act_outcomes: cards marked "I'm on it" this month, "Sent a quote" and "Got the job" answers given this month, and the sum of the
 * amounts they typed for those jobs. Null (no line at all) when the member gave no answer this month, or on any failure (before 0046).
 * "This month" starts on the 1st on the member's clock.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { localDay, localHourMs } from '@/lib/email/member-time';
import { ACT_TABLE, isActOutcome } from './outcome';

type Db = { from(table: string): unknown };

export interface ActResults {
  onIt: number;
  quotes: number;
  jobs: number;
  /** Sum of the amounts typed for this month's jobs; 0 when none was typed. */
  amountUsd: number;
}

/** Midnight on the 1st of the member's current month, on the member's clock (as an ISO instant). */
export function monthStartIso(now: Date, tz: string): string {
  const day = Number(localDay(now.getTime(), tz).slice(8, 10));
  return new Date(localHourMs(now.getTime(), tz, 0, -(day - 1))).toISOString();
}

/** Pure: the counts from the member's rows. Null when there is no answer in the month. */
export function actResultsOf(rows: ReadonlyArray<{ on_it_at?: unknown; outcome?: unknown; value_usd?: unknown; answered_at?: unknown }>, sinceIso: string): ActResults | null {
  const since = Date.parse(sinceIso);
  const inMonth = (v: unknown) => typeof v === 'string' && Date.parse(v) >= since;
  let onIt = 0;
  let quotes = 0;
  let jobs = 0;
  let amountUsd = 0;
  for (const r of rows) {
    if (inMonth(r.on_it_at)) onIt++;
    if (!isActOutcome(r.outcome) || !inMonth(r.answered_at)) continue;
    if (r.outcome === 'quote') quotes++;
    if (r.outcome === 'job') {
      jobs++;
      if (typeof r.value_usd === 'number' && Number.isFinite(r.value_usd) && r.value_usd > 0) amountUsd += r.value_usd;
    }
  }
  const answers = rows.filter((r) => isActOutcome(r.outcome) && inMonth(r.answered_at)).length;
  return answers > 0 ? { onIt, quotes, jobs, amountUsd } : null;
}

export async function readActResults(db: Db, userId: string, now: Date, tz: string): Promise<ActResults | null> {
  try {
    const since = monthStartIso(now, tz);
    // One member's rows (one per card they acted on); the month is filtered here.
    const { data, error } = await (db as Pick<SupabaseClient, 'from'>).from(ACT_TABLE).select('on_it_at, outcome, value_usd, answered_at').eq('user_id', userId).limit(1000);
    if (error || !Array.isArray(data)) return null;
    return actResultsOf(data as Array<Record<string, unknown>>, since);
  } catch {
    return null;
  }
}
