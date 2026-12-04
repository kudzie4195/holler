import { rateDigest, type Limit } from '@/lib/auth/limits';

/**
 * Round 50 (review P1-3): HOLLER_HARDENING_ENABLED=log. A request that would have been limited is served as usual and counted here
 * instead, in the same holler_rate_limits table the limiter writes (no migration): one counter per surface per UTC day, and one row per
 * address bucket per surface per day (a keyed hash, never the address), so the health email can say "N requests from M addresses".
 * Rows are named hardening-log:<surface>:<YYYY-MM-DD> and hardening-log:<surface>-bucket:<YYYY-MM-DD>:<hash>; the limiter's own 1%
 * cleanup removes them after two days.
 */
export type LogSurface = 'page' | 'check';

const NEVER = 2_000_000_000;
const TWO_DAYS = 2 * 86_400;

export function logDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function wouldLimitKeys(surface: LogSurface, bucket: string, now: number): Limit[] {
  const day = logDay(now);
  return [
    { key: `hardening-log:${surface}:${day}`, max: NEVER, windowSeconds: TWO_DAYS },
    { key: `hardening-log:${surface}-bucket:${day}:${rateDigest(bucket)}`, max: NEVER, windowSeconds: TWO_DAYS },
  ];
}

/** Adds one would-be-limited request. Never throws, never blocks the answer for long (the caller does not await it on a page). */
export async function recordWouldLimit(
  hitFn: (limits: Limit[]) => Promise<'allowed' | 'limited' | 'error'>,
  surface: LogSurface,
  bucket: string,
  now: number = Date.now(),
): Promise<void> {
  try {
    await hitFn(wouldLimitKeys(surface, bucket, now));
  } catch {
    // the log never changes an answer
  }
}
