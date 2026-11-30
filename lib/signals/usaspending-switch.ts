/**
 * Round 37: the switch for the wider USAspending window. HOLLER_USASPENDING_WINDOW_ENABLED is OFF unless "1", "true", "on" or "yes" (any
 * case). Server only (the adapter runs in the scan), read at call time, so a change needs no rebuild.
 *
 * Why: the request asks for awards by last_modified_date from the day of the previous run to today. holler_scan_runs shows one run that
 * returned 12 awards (2026-11-17, the first run, a 30 day window) and then 24 runs with 0 rows and no error. A window that starts at the
 * previous run's day, which is today for the evening run, is empty whenever the portal's nightly load has not yet stamped today's
 * modifications. On: the window always covers at least the last USASPENDING_MIN_WINDOW_DAYS days. Awards already stored are skipped by
 * their id, so a repeated row changes nothing. Off: the request is exactly what it was.
 */
export const USASPENDING_WINDOW_FLAG = 'HOLLER_USASPENDING_WINDOW_ENABLED';

/** The fewest days of last_modified_date the request covers while the switch is on. */
export const USASPENDING_MIN_WINDOW_DAYS = 3;

export function usaspendingWindowEnabled(value: string | undefined = typeof process !== 'undefined' ? process.env.HOLLER_USASPENDING_WINDOW_ENABLED : undefined): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}
