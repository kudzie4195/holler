import { coverageFor, type CoverageState } from '@/lib/check/cells';
import { isServedZip } from '@/lib/check/coverage';
import { checkVerdictOf, type CheckVerdict } from '@/lib/check/log';
import { lookupZip } from '@/lib/geo';

/**
 * Round 38: does this profile wait for its area? Pure: no database, no clock. It asks the one coverage answer every page asks
 * (lib/check/cells.ts coverageFor with lib/check/coverage.ts isServedZip), so a member waits exactly when /check would not have said "live".
 *
 * A member picks up to five trades. The area is live for them when ANY of their trades is live at their ZIP: the trial then starts at sign-up,
 * as it always did, because there is something to alert on from day one. They wait only when none is live.
 * A profile with no readable ZIP or no trade never waits (nothing is known, and the trial starts as it did before this switch existed).
 */
export interface WaitProfile {
  zip: string | null;
  categories: readonly string[] | null;
  lat?: number | null;
  lon?: number | null;
  state?: string | null;
}

export interface WaitDecision {
  /** True: not live for any trade, so the trial waits. */
  waiting: boolean;
  /** True only when at least one trade is live at the ZIP. False with `waiting` false means nothing was known (no ZIP, no trade): never a reason to start a waiting trial. */
  live: boolean;
  /** The trade the waiting line names (the best answer among the member's trades), or null. */
  trade: string | null;
  verdict: CheckVerdict | null;
  /** The measured centre of that trade's answer, or null. */
  cell: string | null;
}

const NO: WaitDecision = { waiting: false, live: false, trade: null, verdict: null, cell: null };
const LIVE: WaitDecision = { ...NO, live: true };

/** Which not-live answer reads best for the member: limited and storm first (some records), then not measured, then waitlist, then outside. */
const RANK: Record<CheckVerdict, number> = { live: 9, limited: 5, storm: 4, no_data: 3, waitlist: 2, outside: 1 };

export function decideWaiting(p: WaitProfile): WaitDecision {
  const trades = [...new Set((p.categories ?? []).filter((x): x is string => typeof x === 'string' && x.length > 0))];
  if (trades.length === 0 || !p.zip || !/^\d{5}$/.test(p.zip)) return NO;
  const place = lookupZip(p.zip);
  const at = place ?? (typeof p.lat === 'number' && typeof p.lon === 'number' && p.state ? { lat: p.lat, lon: p.lon, state: p.state } : null);
  if (!at) return NO;
  const served = isServedZip(at);
  let best: { trade: string; verdict: CheckVerdict; cell: string | null } | null = null;
  for (const trade of trades) {
    const c = coverageFor(at, trade, served);
    const verdict = checkVerdictOf(c, served);
    if (verdict === 'live') return LIVE;
    if (!best || RANK[verdict] > RANK[best.verdict]) best = { trade, verdict, cell: c.centre };
  }
  return best ? { waiting: true, live: false, ...best } : NO;
}

/** The coverage state of one trade at a ZIP, for tests and the owner view. */
export function stateOf(zip: string, trade: string): CoverageState | null {
  const place = lookupZip(zip);
  return place ? coverageFor(place, trade, isServedZip(place)).state : null;
}
