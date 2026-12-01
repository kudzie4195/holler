import { switchOn } from '@/lib/build-switches';

/**
 * Round 38: HOLLER_CHECK_LOG_ENABLED. Off unless 1, true, on or yes (any case). Off: /check, /es/check and the sign-up coverage line write
 * nothing, read nothing and add no query parameter to the sign-up button, so every answer is what it was. Server only: read at call time,
 * never inlined into a browser bundle.
 */
export const CHECK_LOG_FLAG = 'HOLLER_CHECK_LOG_ENABLED';

export function checkLogEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_CHECK_LOG_ENABLED);
}
