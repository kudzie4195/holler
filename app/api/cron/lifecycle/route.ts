import { createAdminClient } from '@/lib/supabase/admin';
import { env, siteUrl } from '@/lib/env';
import { sendEmail } from '@/lib/email';
import { isCronAuthorized } from '@/lib/email/cron-auth';
import { createStore, runLifecycle } from '@/lib/lifecycle';
import { rankSignals, scoresFor } from '@/lib/ai';
import { matchScope } from '@/lib/plan/scope';
import { repairTrialForCron } from '@/lib/auth/trial';
import { loadMemberLangs } from '@/lib/auth/member-lang';
import { trialWaitsEnabled } from '@/lib/trial-wait/switch';
import { WAIT_BUDGET_MS, runWaitingTrials } from '@/lib/trial-wait/run';
import { RUN_BUDGET_MS } from '@/lib/lifecycle/run';
import { waitingUserIds } from '@/lib/trial-wait/ids';
import { loadWaitCounts } from '@/lib/trial-wait/counts';
import { track } from '@/lib/analytics/server';
import { checkLogEnabled } from '@/lib/check/log-switch';
import { pruneCheckLog } from '@/lib/check/log';

export const maxDuration = 60;

/**
 * Hourly. Sends the welcome, trial_ending and trial_ended emails (lib/lifecycle). Same Bearer-only protection as the other cron routes.
 *   ?dry=1  lists who would get what (user id, kind, variant) and sends nothing; no ledger row is written.
 * At most 200 members per run. Overlapping runs send once: the ledger row is inserted first and only the insert that succeeds sends.
 */
export async function GET(req: Request) {
  if (!isCronAuthorized(req, env.CRON_SECRET)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const started = Date.now();
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return Response.json({ error: 'not_configured' }, { status: 503 });
  }
  const dry = new URL(req.url).searchParams.get('dry') === '1';
  // Round 38: both switches default off, and while they are off nothing below them runs and the answer is what it was.
  const waits = trialWaitsEnabled();
  // Round 38 (HOLLER_TRIAL_WAITS_ENABLED): the waiting trials run FIRST, inside their own try and a 15 second budget (start the trial of a member whose
  // area is live now; the two waiting emails). The lifecycle emails then get what is left of their 50 seconds, so the 60 second function limit holds
  // and neither can fail the other. The /check log is pruned once a day, in the 04:xx UTC run. Keys are absent while their switch is off.
  const extra: Record<string, unknown> = {};
  if (waits) {
    try {
      extra.trialWaits = await runWaitingTrials({
        admin,
        send: sendEmail,
        siteUrl,
        secret: env.CRON_SECRET as string,
        dry,
        budgetMs: WAIT_BUDGET_MS,
        counts: (profile, now) => loadWaitCounts(profile, { db: admin, now }),
        track: (userId) => track('trial_start', { userId }),
      });
    } catch (e) {
      console.error('[trial-wait] run failed:', e instanceof Error ? e.message : e);
      extra.trialWaits = { ok: false, error: 'run_failed' };
    }
  }
  try {
    const result = await runLifecycle({
      store: createStore(admin),
      send: sendEmail,
      siteUrl,
      secret: env.CRON_SECRET as string,
      dry,
      // Round 18: a member the app would extend (old 14-day row, migration 0028 not applied yet) is extended before any trial email.
      repairTrial: (userId, now) => repairTrialForCron(admin, userId, now),
      // The members' languages (round 18 ES): the profile's language column, read once per run in chunks of 100, on its own so a
      // database without migration 0024 changes nothing (English). Never throws.
      langsFor: (userIds) => loadMemberLangs(admin, userIds),
      // Round 38: a member whose trial is waiting is due none of the three trial emails (lib/trial-wait). Only while HOLLER_TRIAL_WAITS_ENABLED is on.
      ...(waits ? { waitingIds: (userIds: string[]) => waitingUserIds(admin, userIds), budgetMs: Math.max(10_000, RUN_BUDGET_MS - (Date.now() - started)) } : {}),
      // Trial-ending "best 3": the stored AI scores for this member's trades (holler_signal_ai, no model call). scoresFor returns an
      // empty map on any error (and before migration 0014), and rankSignals then keeps severity and recency, so the order never breaks.
      rankFor: async (p, items) => {
        // The plan-limited trades (lib/plan/scope.ts), the same list matching uses.
        const scores = await scoresFor(admin, items.map((i) => i.id), matchScope(p).categories);
        if (scores.size === 0) return undefined;
        const idOf = (x: unknown) => (typeof (x as { id?: unknown }).id === 'number' ? ((x as { id: number }).id) : -1);
        return (list) =>
          rankSignals(list.map((x) => ({ id: idOf(x), severity: x.severity ?? null, occurred_at: x.occurredAt, x })), scores).map((r) => r.x);
      },
    });
    if (checkLogEnabled() && !dry && new Date().getUTCHours() === 4) extra.checkLogPruned = await pruneCheckLog({ db: admin });
    return Response.json({ ...result, ...extra, ms: Date.now() - started });
  } catch (e) {
    console.error('[lifecycle] run failed:', e instanceof Error ? e.message : e);
    return Response.json({ error: 'run_failed' }, { status: 500 });
  }
}
