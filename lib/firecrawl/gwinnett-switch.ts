/**
 * Round 37: the switch for the longer Gwinnett extraction limit. HOLLER_GWINNETT_LONG_TIMEOUT_ENABLED is OFF unless "1", "true", "on" or
 * "yes" (any case). Server only (the scan runs the source), read at call time from the pipeline's env, so a change needs no rebuild.
 *
 * Why: bids-gwinnett's JSON extraction ran past its 30 s limit (Firecrawl answered 408) on 5 of 7 days. The source is on in production
 * (HOLLER_BIDS_ENABLED and HOLLER_LOCAL_BIDS_ENABLED), so a change to how long it waits is a change to a live path and sits behind this
 * switch. On: the daily run that follows a timed-out extraction (the ledger says "pending" and the last scan row says "timeout") waits up
 * to 34 s for the same single extraction and keeps 3 s after it for the ledger write. Off: the limits are exactly what they were.
 */
export const GWINNETT_LONG_TIMEOUT_FLAG = 'HOLLER_GWINNETT_LONG_TIMEOUT_ENABLED';

/** The one source this applies to. */
export const GWINNETT_SOURCE_ID = 'bids-gwinnett';

export function gwinnettLongTimeoutEnabled(value: string | undefined): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}
