import type { SupabaseClient } from '@supabase/supabase-js';
import { TRIAL_DAYS, trialEndFromStart } from '@/lib/auth/membership';
import { decideWaiting, type WaitProfile } from './decide';
import { PLACEHOLDER_FLOOR_DAYS, isMissingTable, isPlaceholderEnd, placeholderEnd, readWaitingRow } from './read';

export { PLACEHOLDER_DAYS, PLACEHOLDER_FLOOR_DAYS, isMissingTable, isPlaceholderEnd, placeholderEnd, readWaitingRow, trialWaitingOf, WAITING_COLUMNS, type WaitingRow } from './read';

/**
 * Round 38: the waiting trial's state (HOLLER_TRIAL_WAITS_ENABLED, migration 0044, table holler_trial_waiting).
 *
 * What "waiting" is, in the database:
 *   - one holler_trial_waiting row for the member with started_at NULL (the trial clock has not started);
 *   - holler_profiles.trial_ends_at holds a PLACEHOLDER far in the future (PLACEHOLDER_DAYS after sign-up), so nothing that reads the trial end
 *     (access, alert emails, push, the lifecycle trial emails) treats the member as expired. It is not a trial end and nothing shows it:
 *     the app, Settings and the API show the waiting card instead (components/trial-waiting-card.tsx), checkout refuses, and the trial rules
 *     (lib/auth/trial.ts) leave the row alone;
 *   - holler_profiles.subscription_status stays 'trialing' with no Stripe subscription, so no code treats the member as paying;
 *   - the one-trial stamp (auth app_metadata holler_trial_started_at) is NOT written: this person has not used their trial.
 * What "the trial starts" is (activateWaiting): started_at is set (the claim), the stamp is written, and the profile gets created_at = now and
 * trial_ends_at = now + TRIAL_DAYS, the full trial counted from that moment. created_at moves because every trial rule measures the trial from
 * the earlier of created_at and the stamp (lib/auth/trial.ts trialStartOf), and the original sign-up time stays in holler_trial_waiting.signed_up_at.
 * The claim is a guarded UPDATE (started_at IS NULL), so two runs, two tabs or a retry start the trial once.
 * Never throws out of a public function except where the doc says so; every failure is logged by code, never by value.
 */
type Db = Pick<SupabaseClient, 'from' | 'auth'>;

interface ProfileRow extends WaitProfile {
  user_id: string;
  created_at: string;
  subscription_status: string;
  stripe_subscription_id?: string | null;
  plan_source?: string | null;
  trial_ends_at: string;
}

const neverPaid = (p: ProfileRow): boolean =>
  p.subscription_status === 'trialing' && !p.stripe_subscription_id && (p.plan_source == null || p.plan_source === 'none');

/**
 * Sign-up: should this new member wait? When yes, writes the waiting row and the placeholder end and returns 'waiting'. Otherwise 'not' and the
 * caller starts the trial as it always did. Any failure is 'not' (the member gets the normal trial: never a half-waiting account).
 * The caller reads the one-trial stamp first and calls this only for a first profile (no stamp): a returning member has had their trial.
 */
export async function enterWaiting(admin: Db, userId: string): Promise<'waiting' | 'not'> {
  try {
    const { data: prof, error } = await admin.from('holler_profiles').select('*').eq('user_id', userId).maybeSingle();
    if (error || !prof) return 'not';
    const p = prof as ProfileRow;
    if (!neverPaid(p)) return 'not';
    const decision = decideWaiting(p);
    if (!decision.waiting || !decision.trade || !decision.verdict) return 'not';
    const existing = await readWaitingRow(admin, userId);
    if (existing === 'error') return 'not';
    if (existing && existing.started_at !== null) return 'not'; // the trial already started once: never wait again
    const row = { user_id: userId, zip: p.zip as string, trade: decision.trade, cell: decision.cell, verdict: decision.verdict, signed_up_at: existing?.signed_up_at ?? p.created_at };
    const { error: wErr } = await admin.from('holler_trial_waiting').upsert(row, { onConflict: 'user_id' });
    if (wErr) {
      if (!isMissingTable(wErr)) console.error('[trial-wait] waiting row failed', wErr.code ?? 'unknown');
      return 'not';
    }
    const placed = await setPlaceholder(admin, userId, p.created_at);
    if (!placed) {
      await admin.from('holler_trial_waiting').delete().eq('user_id', userId).is('started_at', null);
      return 'not';
    }
    return 'waiting';
  } catch (e) {
    console.error('[trial-wait] enterWaiting failed', e instanceof Error ? e.message : 'unknown');
    return 'not';
  }
}

/** Writes the placeholder end on a never-paid trialing row. True when the row now holds it. */
async function setPlaceholder(admin: Db, userId: string, createdAt: string): Promise<boolean> {
  let q = admin.from('holler_profiles').update({ trial_ends_at: placeholderEnd(createdAt) }).eq('user_id', userId).eq('subscription_status', 'trialing').is('stripe_subscription_id', null);
  q = q.or('plan_source.is.null,plan_source.eq.none');
  const { data, error } = await q.select('user_id');
  if (error) {
    console.error('[trial-wait] placeholder failed', error.code ?? 'unknown');
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

export type ActivateResult = 'started' | 'already' | 'failed';

/**
 * Starts the trial of a waiting member NOW, with its full length: see the header. Idempotent: only the call that sets started_at goes on; a
 * second call answers 'already'. A failure after the claim gives the claim back ('failed'), and the profile write is guarded so a retry never
 * starts the clock a second time. `track` records the trial_start funnel step (never throws).
 */
export async function activateWaiting(
  admin: Db,
  userId: string,
  now: Date,
  hooks: { track?: (userId: string) => Promise<void>; suppressWelcome?: boolean } = {},
): Promise<ActivateResult> {
  const at = now.toISOString();
  let claimed = false;
  const release = async () => {
    if (!claimed) return;
    try {
      await admin.from('holler_trial_waiting').update({ started_at: null }).eq('user_id', userId);
    } catch {
      // the next run finds the row still waiting and tries again
    }
  };
  try {
    const { data: got, error: cErr } = await admin.from('holler_trial_waiting').update({ started_at: at }).eq('user_id', userId).is('started_at', null).select('user_id');
    if (cErr) return 'failed';
    if (!Array.isArray(got) || got.length === 0) return 'already';
    claimed = true;

    const { error: sErr } = await admin.auth.admin.updateUserById(userId, { app_metadata: { holler_trial_started_at: at } });
    if (sErr) {
      await release();
      return 'failed';
    }

    // Guarded by the placeholder: a retry after a lost answer finds the profile already started and writes nothing a second time.
    const floor = new Date(now.getTime() + PLACEHOLDER_FLOOR_DAYS * 86_400_000).toISOString();
    let q = admin
      .from('holler_profiles')
      .update({ created_at: at, trial_ends_at: trialEndFromStart(at) })
      .eq('user_id', userId)
      .eq('subscription_status', 'trialing')
      .is('stripe_subscription_id', null)
      .gt('trial_ends_at', floor);
    q = q.or('plan_source.is.null,plan_source.eq.none');
    const { data: moved, error: pErr } = await q.select('user_id');
    if (pErr) {
      await release();
      return 'failed';
    }
    if (!Array.isArray(moved) || moved.length === 0) {
      // Nothing matched: either an earlier attempt already started the trial (end no longer a placeholder), or the member is gone or pays.
      const { data: cur, error: rErr } = await admin.from('holler_profiles').select('trial_ends_at, subscription_status').eq('user_id', userId).maybeSingle();
      const c = cur as { trial_ends_at?: string; subscription_status?: string } | null;
      if (rErr || !c || isPlaceholderEnd(c.trial_ends_at, now) || c.subscription_status !== 'trialing') {
        await release();
        return 'failed';
      }
    }

    // The lifecycle welcome ("your account is a day old") would arrive a day after the trial starts: it is not due, the live email says it.
    if (hooks.suppressWelcome !== false) {
      try {
        await admin.from('holler_lifecycle_sends').upsert([{ user_id: userId, kind: 'welcome' }], { onConflict: 'user_id,kind', ignoreDuplicates: true });
      } catch {
        // a welcome that is sent anyway is harmless
      }
    }
    try {
      await hooks.track?.(userId);
    } catch {
      // the funnel never blocks the start
    }
    return 'started';
  } catch (e) {
    console.error('[trial-wait] activate failed', e instanceof Error ? e.message : 'unknown');
    await release();
    return 'failed';
  }
}

/**
 * A waiting member changed their trade or ZIP (Settings): start the trial now when the new answer is live, otherwise keep waiting and refresh
 * the row's trade, ZIP and verdict. Does nothing for a member who is not waiting (a live-area member is never moved into waiting). Never throws.
 */
export async function reconcileWaiting(
  admin: Db,
  userId: string,
  now: Date,
  hooks: Parameters<typeof activateWaiting>[3] = {},
): Promise<'not_waiting' | 'started' | 'waiting' | 'failed'> {
  try {
    const row = await readWaitingRow(admin, userId);
    if (row === 'error') return 'failed';
    if (!row || row.started_at !== null) return 'not_waiting';
    const { data: prof, error } = await admin.from('holler_profiles').select('*').eq('user_id', userId).maybeSingle();
    if (error || !prof) return 'failed';
    const d = decideWaiting(prof as ProfileRow);
    if (d.live) {
      const r = await activateWaiting(admin, userId, now, hooks);
      return r === 'failed' ? 'failed' : 'started';
    }
    if (!d.waiting) return 'waiting'; // nothing known about the place: stay as we are
    const p = prof as ProfileRow;
    if (d.trade && d.verdict && (row.zip !== p.zip || row.trade !== d.trade || row.verdict !== d.verdict || row.cell !== d.cell)) {
      await admin.from('holler_trial_waiting').update({ zip: p.zip, trade: d.trade, cell: d.cell, verdict: d.verdict }).eq('user_id', userId).is('started_at', null);
    }
    return 'waiting';
  } catch {
    return 'failed';
  }
}

/** The time a started trial ends, for the live email. */
export function startedTrialEnd(startedAt: string): string {
  return trialEndFromStart(startedAt);
}

export { TRIAL_DAYS };
