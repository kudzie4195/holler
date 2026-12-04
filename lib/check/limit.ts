import { LIMITS, rateKey, type Limit } from '@/lib/auth/limits';
import { maybeRefreshInBackground, verifiedCrawler } from '@/lib/hardening/crawlers';
import { ipBucket } from '@/lib/hardening/ip';
import { recordWouldLimit } from '@/lib/hardening/log-mode';
import { isSignedInMember, type HeaderReader, type MemberDeps } from '@/lib/hardening/member';
import { hardeningMode } from '@/lib/hardening/switch';

/** Results views per IP per window. A person comparing a few ZIPs and trades stays far below it. */
export const CHECK_MAX_VIEWS = 15;
export const CHECK_WINDOW_SECONDS = 60;

export function checkIpLimit(ip: string): Limit {
  return { key: rateKey('check', 'ip', ip), max: CHECK_MAX_VIEWS, windowSeconds: CHECK_WINDOW_SECONDS };
}

/**
 * allowed: read as usual.
 * limited: show the "try again in a minute" state and do not touch the database.
 * unavailable: the limiter itself could not run (no database, migration missing). The page then reads through the shared
 * remote cache only as far as that cache already holds the entry; a miss is one bounded query per cache key, and a failed
 * read is remembered for a minute, so a down database is not hammered.
 */
export type CheckGate = 'allowed' | 'limited' | 'unavailable';

export async function gateCheck(
  ip: string,
  hitFn: (limits: Limit[]) => Promise<'allowed' | 'limited' | 'error'>,
  // Round 50 (HOLLER_HARDENING_ENABLED): the request's headers, for the crawler and member checks. Unused with the switch off.
  opts: { headers?: HeaderReader | null; member?: MemberDeps } = {},
): Promise<CheckGate> {
  try {
    const mode = hardeningMode();
    // Off: the one per-minute limit on the raw address, exactly as before.
    if (mode === 'off') {
      const r = await hitFn([checkIpLimit(ip)]);
      return r === 'allowed' ? 'allowed' : r === 'limited' ? 'limited' : 'unavailable';
    }
    maybeRefreshInBackground();
    const exempt = async () => !!verifiedCrawler(ip, opts.headers?.get('user-agent')) || (!!opts.headers && (await isSignedInMember(opts.headers, opts.member)));
    const bucket = ipBucket(ip);
    if (mode === 'log') {
      // Log: the limit that runs today stays exactly as it is; the hourly per-/64 limit is counted on the side and never limits.
      const r = await hitFn([checkIpLimit(ip)]);
      if (!(await exempt()) && (await hitFn([LIMITS.checkIpHour(bucket)])) === 'limited') await recordWouldLimit(hitFn, 'check', bucket);
      return r === 'allowed' ? 'allowed' : r === 'limited' ? 'limited' : 'unavailable';
    }
    // On: verified crawlers and signed-in members are never limited; everyone else per /64, 15 a minute and 120 an hour.
    if (await exempt()) return 'allowed';
    const r = await hitFn([checkIpLimit(bucket), LIMITS.checkIpHour(bucket)]);
    return r === 'allowed' ? 'allowed' : r === 'limited' ? 'limited' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}
