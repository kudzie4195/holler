import { switchOn } from '@/lib/build-switches';

/**
 * Round 40: the three alert-email switches. Each is off unless 1, true, on or yes (any case). Server only: read at call time from
 * process.env by the notify cron and the recap link route, never inlined into a browser bundle (no client code reads them).
 *
 *  - HOLLER_ALERT_CARDS_V2: the redesigned alert email (lib/email/alert-v2.ts): one tag, freshness and distance per card, one primary
 *    button, at most two full cards per kind, the first-alert and "new since" stages. Off: renderDigest, byte for byte as before.
 *  - HOLLER_ALERT_PRO_TIMING: a Solo member's alerts wait for 7am or 4pm in the member's local time (lib/email/alert-timing.ts). Pro is
 *    unchanged. Independent of the first switch.
 *  - HOLLER_WEEKLY_RECAP: the Monday recap email (lib/email/weekly-recap.ts) and the "recap only" preference. Needs migration 0045.
 */
export function alertCardsV2Enabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_ALERT_CARDS_V2);
}

export function alertProTimingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_ALERT_PRO_TIMING);
}

export function weeklyRecapEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_WEEKLY_RECAP);
}
