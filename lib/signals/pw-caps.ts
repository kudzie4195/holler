import { haversineMi } from '@/lib/geo';
import { localDate } from '@/lib/storms/zones';
import { siteAddressFromSummary } from './permit-value';
import { PW_GRAFFITI_PER_DAY } from './pw-switch';

/**
 * Round 35 review (P1-1, P2-3, second review P2-C): volume limits on a pressure-washing member's cards (HOLLER_PW_RULES_ENABLED on,
 * lib/signals/pw-switch.ts). Pure: the scan and the rematch pass what the member already got in the last 7 days (lib/signals/pw-history.ts
 * reads it), the replay and the tests pass an in-memory history.
 *
 *   graffiti   private-property graffiti (lead-rules.ts pwRuleOf kind 'graffiti') is a heads-up, at most PW_GRAFFITI_PER_DAY a day per member
 *              (the member's own local day), and at most one alert per block per 7 days (a second request within PW_BLOCK_MI of one that
 *              went out). San Francisco: 94 requests in 5.3 days of 311 rows, up to 28 a day, which would bury the permits this rule set
 *              exists for.
 *   building   one alert per building or complex per 7 days: permits on the same street, within PW_SAME_BUILDING_NUMBERS house numbers AND
 *              within PW_SAME_PLACE_M metres of each other (Los Angeles Canoga Ave buildings A to D; New Orleans 523 and 527 Dumaine St, one
 *              project), or at the same point when no street is printed.
 *
 * A card over a limit is HELD, never dropped: it is stored and shown in the feed (feed only, not emailed or pushed), so no card is lost
 * silently. Only a card that went out as an alert takes a place or counts toward the day; a feed-only card never blocks a later alert. Only
 * cards shown under the pw trade take part (the caller passes place null for any other).
 */
export { PW_GRAFFITI_PER_DAY };
export const PW_WINDOW_DAYS = 7;
/** A block: two graffiti requests within this distance are the same block. */
export const PW_BLOCK_MI = 0.06;
/** Two permits on one street within this many house numbers are a candidate for one building or complex... */
export const PW_SAME_BUILDING_NUMBERS = 100;
/** ...and are one only when their points are within this many metres (an address 20 miles away on a street of the same name is not). */
export const PW_SAME_PLACE_M = 60;
const PW_SAME_PLACE_MI = PW_SAME_PLACE_M / 1609.344;
const SAME_POINT_MI = 0.03;
const DAY = 86_400_000;

export type PwCapKind = 'graffiti' | 'building';

/**
 * Where a capped card is: a block (graffiti) or a building (a permit's street and house number, else its point). `block` is the first
 * number of a Queens-style address ("67-30": block 67, house 30), null for an ordinary house number.
 */
export interface PwPlace {
  kind: PwCapKind;
  street: string | null;
  num: number | null;
  block?: number | null;
  lat: number | null;
  lon: number | null;
}

/** One card the member already holds, for the caps: where, when it was stored, and whether it went out as an alert (no hold). */
export interface PwPast {
  place: PwPlace;
  at: number;
  alert: boolean;
}

const UNIT_RE = /\s+(?:bldg\.?|building|ste\.?|suite|unit|apt\.?|#|fl\.?|floor)\s*[\w-]*$/i;

/** The street of a permit's site address without house number and unit, upper case ("N CANOGA AVE"), and its house number. */
export function streetOf(summary: string | null | undefined): { street: string; num: number | null; block: number | null } | null {
  const site = siteAddressFromSummary(summary);
  if (!site) return null;
  let a = site.address.toUpperCase().replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3 && UNIT_RE.test(a); i++) a = a.replace(UNIT_RE, '').trim();
  // "67-30 DARTMOUTH STREET" (Queens): block 67, house 30. Any other number is the house number itself.
  const m = /^(\d+)(?:-(\d+))?[A-Z]?\s+(.+)$/.exec(a);
  if (!m) return { street: a, num: null, block: null };
  return m[2] !== undefined ? { street: m[3].trim(), num: Number(m[2]), block: Number(m[1]) } : { street: m[3].trim(), num: Number(m[1]), block: null };
}

const hasPoint = (lat: number | null | undefined, lon: number | null | undefined) => typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon);

/** The place of a capped card, or null when the card is not capped. `kind` comes from the pw rule (pwRuleOf). */
export function pwPlaceOf(kind: string | null | undefined, sig: { summary?: string | null; lat?: number | null; lon?: number | null; subtype?: string | null; kind?: string | null }): PwPlace | null {
  const lat = hasPoint(sig.lat, sig.lon) ? (sig.lat as number) : null;
  const lon = lat !== null ? (sig.lon as number) : null;
  if (kind === 'graffiti') return { kind: 'graffiti', street: null, num: null, lat, lon };
  const permit = (sig.subtype ?? '').toLowerCase() === 'permit' || (sig.kind ?? '').toLowerCase() === 'permit';
  if (!permit) return null;
  const st = streetOf(sig.summary);
  if (!st && lat === null) return null;
  return { kind: 'building', street: st?.street ?? null, num: st?.num ?? null, block: st?.block ?? null, lat, lon };
}

/** Two places are the same block (graffiti) or the same building or complex (permits). */
export function samePlace(a: PwPlace, b: PwPlace): boolean {
  if (a.kind !== b.kind) return false;
  const dist = a.lat !== null && b.lat !== null ? haversineMi(a.lat, a.lon as number, b.lat, b.lon as number) : null;
  if (a.kind === 'graffiti') return dist !== null && dist <= PW_BLOCK_MI;
  if (a.street && b.street) {
    if (a.street !== b.street) return false;
    // Queens: 67-30 and 68-12 are different blocks of the street whatever the second numbers are.
    if ((a.block ?? null) !== (b.block ?? null)) return false;
    if (a.num === null || b.num === null) {
      if (a.num !== b.num) return false;
    } else if (Math.abs(a.num - b.num) > PW_SAME_BUILDING_NUMBERS) return false;
    // The same street name can be a different town: with both points known they must be close. A card with no point is judged by its
    // address alone (the caller holds, never drops, so a wrong merge costs an email, not a card).
    return dist === null || dist <= PW_SAME_PLACE_MI;
  }
  return dist !== null && dist <= SAME_POINT_MI;
}

/** The day a card counts toward: the member's own local day (their state's zone, lib/storms/zones.ts), else the UTC day. */
function dayKey(ms: number, zone: string | null): string {
  return (zone ? localDate(new Date(ms), zone) : null) ?? new Date(ms).toISOString().slice(0, 10);
}

/**
 * The caps for one member's cards of one scan, in the order they are kept (best first). Returns, per card: 'keep' (as it is) or 'hold'
 * (stored, feed only: a graffiti alert over today's cap, or a second alert for a block or building this week). Never drops a card. Cards
 * whose place is null, and cards that are not alerts, are kept as they are and take no place. `past` is what the member already holds (any
 * order); only its alerts count. `zone`: the member's IANA time zone, so "a day" is theirs. `historyKnown` false (the read failed): every
 * graffiti alert is held, so a failed read can never send more than the cap.
 */
export function pwCapDecisions(
  cards: ReadonlyArray<{ place: PwPlace | null; alert: boolean }>,
  past: readonly PwPast[],
  nowMs: number,
  historyKnown = true,
  zone: string | null = null,
): Array<'keep' | 'hold'> {
  const since = nowMs - PW_WINDOW_DAYS * DAY;
  const seen: PwPlace[] = past.filter((p) => p.alert && p.at >= since).map((p) => p.place);
  const todayKey = dayKey(nowMs, zone);
  let today = past.filter((p) => p.alert && p.place.kind === 'graffiti' && dayKey(p.at, zone) === todayKey).length;
  return cards.map((c) => {
    if (!c.place || !c.alert) return 'keep';
    const place = c.place;
    if (seen.some((s) => samePlace(s, place))) return 'hold';
    if (place.kind === 'graffiti' && (!historyKnown || today >= PW_GRAFFITI_PER_DAY)) return 'hold';
    seen.push(place);
    if (place.kind === 'graffiti') today++;
    return 'keep';
  });
}

/**
 * The caps over a stretch of time, one card at a time in date order, as if each card had arrived in its own scan on its own day: what the
 * replay, /check and the measurement count. Returns the decision per input card (same order as `cards`).
 */
export function pwCapTimeline(cards: ReadonlyArray<{ place: PwPlace | null; alert: boolean; at: number }>, zone: string | null = null): Array<'keep' | 'hold'> {
  const order = cards.map((c, i) => ({ c, i })).sort((a, b) => a.c.at - b.c.at || a.i - b.i);
  const past: PwPast[] = [];
  const out: Array<'keep' | 'hold'> = new Array(cards.length);
  for (const { c, i } of order) {
    const [d] = pwCapDecisions([c], past, c.at, true, zone);
    out[i] = d;
    if (d === 'keep' && c.alert && c.place) past.push({ place: c.place, at: c.at, alert: true });
  }
  return out;
}
