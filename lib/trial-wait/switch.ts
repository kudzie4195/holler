import { switchOn } from '@/lib/build-switches';

/**
 * Round 38: HOLLER_TRIAL_WAITS_ENABLED. Off unless 1, true, on or yes (any case). On: a member who signs up for a trade and ZIP whose cell is
 * not live (lib/check/cells.ts) is created in a "waiting" state: the free trial clock has not started and nothing is charged, and the trial
 * starts, with its full length, the day the area goes live (lib/trial-wait). Off: every path is what it was. Server only: read at call time,
 * never inlined into a browser bundle.
 */
export const TRIAL_WAITS_FLAG = 'HOLLER_TRIAL_WAITS_ENABLED';

export function trialWaitsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_TRIAL_WAITS_ENABLED);
}
