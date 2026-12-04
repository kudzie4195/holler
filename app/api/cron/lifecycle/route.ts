import { createAdminClient } from '@/lib/supabase/admin';
import { env, siteUrl } from '@/lib/env';
import { sendEmail } from '@/lib/email';
import { isCronAuthorized } from '@/lib/email/cron-auth';
import { createStore, runLifecycle } from '@/lib/lifecycle';
import { rankSignals, scoresFor } from '@/lib/ai';
import { matchScope } from '@/lib/plan/scope';
import { repairTrialForCron } from '@/lib/auth/trial';
import { loadMemberLangs } from '@/lib/auth/member-lang';
import { pruneCheckLog } from '@/lib/check/log';
import { feedbackPurgeDue, feedbackTableExists, purgeOldFeedback } from '@/lib/site-feedback/service';
import { feedbackWidgetEnabled } from '@/lib/site-feedback/switch';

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
    // Round 38: the /check log keeps 180 days. Deleted once a day in the 04:xx UTC run, whatever HOLLER_CHECK_LOG_ENABLED says (turning the log
    // off must not keep old rows for ever). Before migration 0043 the delete fails and is ignored. Not in a dry run. The key is absent otherwise.
    const pruned = !dry && new Date().getUTCHours() === 4 ? await pruneCheckLog({ db: admin }) : null;
    // Round 49: the feedback form's email and message are wiped after 365 days, in the same 04:xx UTC run, whatever HOLLER_FEEDBACK_WIDGET
    // says (switching the form off must not keep old answers for ever). While the switch is on the table exists (0048 is its first step), so
    // the wipe runs; while it is off it runs only once the REST API's table list (a plain 200) shows the table, so before 0048 nothing
    // fails and nothing is logged. The result is reported only while the switch is on, so with it off the answer is what it was.
    const fbDue = await feedbackPurgeDue({ dry, now: new Date(), on: feedbackWidgetEnabled(), exists: () => feedbackTableExists() });
    const fbPurged = fbDue ? await purgeOldFeedback(admin) : null;
    return Response.json({
      ...result,
      ...(pruned === null ? {} : { checkLogPruned: pruned }),
      ...(fbPurged === null || !feedbackWidgetEnabled() ? {} : { feedbackPurged: fbPurged }),
      ms: Date.now() - started,
    });
  } catch (e) {
    console.error('[lifecycle] run failed:', e instanceof Error ? e.message : e);
    return Response.json({ error: 'run_failed' }, { status: 500 });
  }
}
