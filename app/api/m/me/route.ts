import { siteUrl } from '@/lib/env';
import { requireMember } from '@/lib/mobile/auth';
import { ok, preflight } from '@/lib/mobile/http';
import { meBody, type MeProfileRow } from '@/lib/mobile/me';
import { repairShortTrial } from '@/lib/auth/trial';
import { createAdminClient } from '@/lib/supabase/admin';
import { TRIAL_DAYS } from '@/lib/auth/membership';
import { trialWaitsEnabled } from '@/lib/trial-wait/switch';
import { trialWaitingOf } from '@/lib/trial-wait/read';

const METHODS = 'GET';

export function OPTIONS(req: Request) {
  return preflight(req, METHODS);
}

/** GET /api/m/me: who is signed in, their profile, access and limits. Works with no profile (needsOnboarding) and when locked. */
export async function GET(req: Request) {
  const m = await requireMember(req, METHODS, { needProfile: false, limit: 'read' });
  if (!m.ok) return m.response;
  const profile = m.ctx.profile as MeProfileRow | null;
  // Round 18: same signed-in repair as /app (lib/auth/trial.ts repairShortTrial). No query unless the row is a short never-paid trial.
  const repairedEnd = await repairShortTrial(m.ctx.user, profile, createAdminClient);
  const row = profile && repairedEnd ? { ...profile, trial_ends_at: repairedEnd } : profile;
  const body = meBody(m.ctx.user, row, siteUrl, Date.now());
  // Round 38 (HOLLER_TRIAL_WAITS_ENABLED): a member whose trial waits for their area has a placeholder trial end that must never reach the app as
  // "days left". The days are the full trial that starts when the area goes live, and `trialWaiting` tells a newer app to say so. Off: not reached.
  if (trialWaitsEnabled() && body.access) {
    const waiting = await trialWaitingOf(createAdminClient(), m.ctx.user.id);
    if (waiting === true) {
      // trialEndsAt is the end the trial WOULD have if it started this moment (an older app prints it as a countdown); never the placeholder.
      const wouldEnd = new Date(Date.now() + TRIAL_DAYS * 86_400_000).toISOString();
      return ok(req, METHODS, { ...body, access: { ...body.access, trialEndsAt: wouldEnd, trialDaysLeft: TRIAL_DAYS, trialWaiting: true } });
    }
  }
  return ok(req, METHODS, body);
}
