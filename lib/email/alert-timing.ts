import { localHourMs, memberTimeZone, wallClock } from './member-time';

/**
 * Round 40 (HOLLER_ALERT_PRO_TIMING): when a Solo member's alert email may go out. Pure.
 *
 * Solo (effective tier 'starter', which includes every trial) gets its alerts batched twice a day, at 7am and at 4pm on the member's own
 * clock (lib/email/member-time.ts: the zone of the main area's state, America/New_York when unknown). The notify cron runs every 15
 * minutes (supabase/cron.sql: :07, :22, :37, :52), so each batch window is one hour long and holds four runs: a run inside the window
 * sends when the member has not been emailed since the window opened. Outside a window the member's matches wait, un-notified, for the
 * next one. A missed run (cron down for an hour) means the batch waits for the next window; nothing is lost.
 *
 * Pro is never held here: the digest's own rules (at most one email an hour) apply, exactly as before.
 */
export const SOLO_BATCH_HOURS: readonly number[] = [7, 16];
export const SOLO_BATCH_WINDOW_MINUTES = 60;

export interface BatchDecision {
  send: boolean;
  /** The zone used. */
  tz: string;
  /** The open window's start (epoch ms) when inside one, else null. */
  windowStartMs: number | null;
  /** The next window's start (epoch ms) when not sending. */
  nextWindowMs: number | null;
}

/** The start of the batch window `now` is in, or null. */
export function batchWindowStart(nowMs: number, tz: string): number | null {
  for (const h of SOLO_BATCH_HOURS) {
    const start = localHourMs(nowMs, tz, h);
    if (nowMs >= start && nowMs < start + SOLO_BATCH_WINDOW_MINUTES * 60_000) return start;
  }
  return null;
}

/** The next window start strictly after `nowMs` (today's later window, else tomorrow's first). */
export function nextBatchWindow(nowMs: number, tz: string): number {
  for (const h of SOLO_BATCH_HOURS) {
    const start = localHourMs(nowMs, tz, h);
    if (start > nowMs) return start;
  }
  return localHourMs(nowMs, tz, SOLO_BATCH_HOURS[0], 1);
}

/**
 * May this member's alert email go out on this run? Pro: always (the 60-minute rule still applies upstream). Solo: only inside a batch
 * window, and only once per window (last_notified_at before the window opened).
 */
export function soloBatchDecision(p: { tier: 'starter' | 'pro'; state: string | null | undefined; lastNotifiedAt: string | null | undefined }, now: Date): BatchDecision {
  const tz = memberTimeZone(p.state);
  const nowMs = now.getTime();
  if (p.tier === 'pro') return { send: true, tz, windowStartMs: null, nextWindowMs: null };
  const start = batchWindowStart(nowMs, tz);
  if (start === null) return { send: false, tz, windowStartMs: null, nextWindowMs: nextBatchWindow(nowMs, tz) };
  const last = p.lastNotifiedAt ? Date.parse(p.lastNotifiedAt) : NaN;
  if (Number.isFinite(last) && last >= start) return { send: false, tz, windowStartMs: start, nextWindowMs: nextBatchWindow(nowMs, tz) };
  return { send: true, tz, windowStartMs: start, nextWindowMs: null };
}

/** The member's local hour, for logs and tests. */
export function localHour(now: Date, state: string | null | undefined): number {
  return wallClock(now.getTime(), memberTimeZone(state)).hour;
}
