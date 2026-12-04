'use server';

import { createClient } from '@/lib/supabase/server';
import { getUser } from '@/lib/auth/session';
import { replyStates, type ReplyState } from '@/lib/requests/service';
import { saveFeedback } from '@/lib/feedback/service';
import { actOnCardEnabled } from '@/lib/act/switch';
import { loadOutcomes, markOnIt, saveOutcome } from '@/lib/act/outcome';
import { actKindOf, bidDueDay } from '@/lib/act/next-step';
import { requestRoutingEnabled, requestsV2Enabled } from '@/lib/requests/v2-switch';

const STATUSES = ['new', 'saved', 'done', 'dismissed'] as const;
type Status = (typeof STATUSES)[number];

/** Updates one of the signed-in user's matches. RLS also restricts this to the owner. */
export async function setMatchStatus(matchId: number, status: string): Promise<{ ok: boolean }> {
  if (!Number.isInteger(matchId) || !STATUSES.includes(status as Status)) return { ok: false };
  // Round 44 (HOLLER_ACT_ON_CARD): "I'm on it" also stamps when. Off: the calls below are exactly what they were.
  if (actOnCardEnabled()) return setMatchStatusAct(matchId, status as Status);
  const user = await getUser();
  if (!user) return { ok: false };
  const supabase = await createClient();
  const { error } = await supabase
    .from('holler_matches')
    .update({ status })
    .eq('id', matchId)
    .eq('user_id', user.id);
  return { ok: !error };
}

/**
 * Reply state of the signed-in member's resident-request matches ('open', 'replied', 'closed', 'full'), keyed by match id.
 * The reply records are service-role only, so this reads them with the admin client after checking the session; only the
 * caller's own matches are looked at. Never throws: on any failure the feed just shows the Reply button and the server decides.
 */
export async function getRequestReplyStates(matchIds: number[]): Promise<Record<number, ReplyState>> {
  if (!Array.isArray(matchIds) || matchIds.length === 0) return {};
  const ids = matchIds.filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200);
  const user = await getUser();
  if (!user || ids.length === 0) return {};
  try {
    const { createAdminClient } = await import('@/lib/supabase/admin');
    // Round 47: with a request switch on, invite replies count toward the 5-reply cap here too. Off: exactly as before.
    return await replyStates(createAdminClient(), user.id, ids, undefined, requestsV2Enabled() || requestRoutingEnabled() ? { invites: true } : {});
  } catch {
    return {};
  }
}

/**
 * Round 44: the same update under the member's own client (RLS), reading back the match's record so "I'm on it" (status 'saved') can stamp
 * holler_act_outcomes.on_it_at with the service role. The stamp is best effort: before migration 0046 it fails and the status still saves.
 */
async function setMatchStatusAct(matchId: number, status: Status): Promise<{ ok: boolean }> {
  const user = await getUser();
  if (!user) return { ok: false };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('holler_matches')
    .update({ status })
    .eq('id', matchId)
    .eq('user_id', user.id)
    .select('signal_id');
  if (error) return { ok: false };
  const row = Array.isArray(data) ? (data[0] as { signal_id?: unknown } | undefined) : undefined;
  if (!row) return { ok: false };
  if (status === 'saved' && typeof row.signal_id === 'number') {
    try {
      // A bid's due day, from the member's own record (RLS), so the follow-up can find it by due day (lib/act/followup.ts).
      let dueOn: string | null = null;
      const { data: sig } = await supabase
        .from('holler_signals')
        .select('source, kind, subtype:data->>subtype, title, summary, expires_at, dueDate:data->>dueDate, deadline:data->>deadline')
        .eq('id', row.signal_id)
        .maybeSingle();
      const s = sig as { source: string; kind: string; subtype?: string | null; title: string; summary?: string | null; expires_at?: string | null; dueDate?: string | null; deadline?: string | null } | null;
      if (s && actKindOf({ ...s, contacts: null }) === 'bid') dueOn = bidDueDay({ dueDate: s.dueDate, deadline: s.deadline, expiresAt: s.expires_at });
      const { createAdminClient } = await import('@/lib/supabase/admin');
      await markOnIt(createAdminClient(), { userId: user.id, matchId, signalId: row.signal_id, now: new Date(), dueOn });
    } catch {
      // the status is saved; only the follow-up timing is lost
    }
  }
  return { ok: true };
}

/**
 * Round 44: the answer to "How did it go?" from a Done card: 'job' (with an optional whole-dollar amount), 'quote' or 'no_luck'. The match
 * must be the member's own (checked with the member's RLS client); the row is written with the service role (lib/act/outcome.ts). A new
 * answer replaces the old one. Off: refused.
 */
export async function submitOutcome(
  matchId: number,
  outcome: string,
  valueUsd?: number | null,
): Promise<{ ok: boolean; error?: 'signed_out' | 'invalid' | 'no_match' | 'not_ready' | 'failed'; outcome?: string; valueUsd?: number | null }> {
  if (!actOnCardEnabled()) return { ok: false, error: 'invalid' };
  if (!Number.isSafeInteger(matchId) || matchId <= 0) return { ok: false, error: 'invalid' };
  const user = await getUser();
  if (!user) return { ok: false, error: 'signed_out' };
  const supabase = await createClient();
  const { data: m, error: mErr } = await supabase.from('holler_matches').select('id, signal_id').eq('id', matchId).eq('user_id', user.id).maybeSingle();
  if (mErr) return { ok: false, error: 'failed' };
  const signalId = (m as { signal_id?: unknown } | null)?.signal_id;
  if (!m || typeof signalId !== 'number') return { ok: false, error: 'no_match' };
  try {
    const { createAdminClient } = await import('@/lib/supabase/admin');
    const r = await saveOutcome(createAdminClient(), { userId: user.id, matchId, signalId, outcome, valueUsd, via: 'feed', now: new Date(), replace: true });
    if (r === 'recorded' || r === 'already') {
      // "Got the job" with no amount keeps an amount stored earlier (lib/act/outcome.ts): the card shows the one that is stored.
      let stored: number | null = outcome === 'job' && typeof valueUsd === 'number' ? valueUsd : null;
      if (outcome === 'job' && stored === null) {
        const got = (await loadOutcomes(supabase, user.id, [matchId])).get(matchId);
        stored = got?.outcome === 'job' ? got.valueUsd : null;
      }
      return { ok: true, outcome, valueUsd: stored };
    }
    return { ok: false, error: r === 'invalid' ? 'invalid' : r === 'not_ready' ? 'not_ready' : 'failed' };
  } catch {
    return { ok: false, error: 'failed' };
  }
}

const FEEDBACK_MESSAGES = {
  signed_out: 'Sign in again to answer.',
  invalid: 'That answer did not look right. Try again.',
  no_match: 'That alert is not in your feed.',
  failed: "That didn't save. Try again.",
} as const;

/**
 * Saves the signed-in member's answer on one alert: 'useful', 'not_relevant' or 'led_to_work' (with an optional whole-dollar job
 * value). One answer per member per signal; a new answer replaces the old one. Refuses a signal the member has no match row for.
 * Uses the member's own client, so RLS (migration 0009) enforces the same rules in the database.
 */
export async function submitFeedback(
  signalId: number,
  verdict: string,
  jobValueUsd?: number | null,
): Promise<{ ok: boolean; error?: string; verdict?: string; jobValueUsd?: number | null }> {
  const user = await getUser();
  if (!user) return { ok: false, error: FEEDBACK_MESSAGES.signed_out };
  const supabase = await createClient();
  const res = await saveFeedback(supabase, user.id, { signalId, verdict, jobValueUsd });
  if (!res.ok) return { ok: false, error: FEEDBACK_MESSAGES[res.error] };
  return { ok: true, verdict: res.state.verdict, jobValueUsd: res.state.jobValueUsd };
}
