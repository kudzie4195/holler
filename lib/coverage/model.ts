import { METROS, metroFor } from '@/lib/geo/metros';
import { isBehind, type SourceState } from '@/lib/signals/source-state';
import { projectUs } from './projection';

/**
 * Round 43: the /coverage map's data, derived (never typed): which places Holler reads local public records for, what it reads in each,
 * and which of the 10 big metros are still waiting for a local feed. Pure: the caller (lib/coverage/load.ts) passes the feed list, the bid
 * list, the source states and the clock; nothing here reads the database, the clock or an env variable itself.
 *
 * WHAT COUNTS AS A LIVE FEED. The same list the free check uses to decide whether it serves a ZIP (lib/check/coverage.ts
 * localSourceCentres, built from lib/signals/capabilities.ts enabledDatasets): a Socrata or ArcGIS dataset that is verified and NOT on
 * probation, plus the Philadelphia Carto feeds only while HOLLER_CARTO_COVERAGE_ENABLED is on. On top of that, a feed must actually be
 * storing records: its source state (holler_source_health, read by lib/coverage/load.ts) must exist, must not be "not set up", and
 * its newest record must be dated within the last LIVE_RECORD_DAYS days. A feed that is switched on but has never stored a record, or
 * whose newest record is older than that, is left out. When the states could not be read at all (`states` null), the switched-on list
 * is used as it is and the page says so (statusKnown false). "Live" here means Holler reads at least one such feed for the place,
 * never that every trade is covered: lib/coverage/view.ts lists each place's live trades from the /check answer.
 * A live feed whose source is delayed, degraded or unavailable stays listed, marked behind, as the coverage notice on /check does.
 *
 * Bids: a city bid feed (lib/signals/adapters/city-bids.ts verified datasets, and the Atlanta-area agency pages only with
 * HOLLER_LOCAL_BIDS_ENABLED on, lib/coverage/view.ts) counts only while the bid switch is on, off probation, and with a known state
 * that says it is set up and has a record in the last LIVE_RECORD_DAYS days. With the states unknown no bid is shown. Bids are not
 * local coverage for /check, so a place with bids alone is never called live.
 *
 * PLACES. A feed whose centre is inside one of the 10 metros (lib/geo/metros.ts metroFor, with the feed's state) belongs to that metro,
 * drawn at the metro centre; any other feed belongs to its own city or county (the dataset's city and state), drawn at the mean of its
 * feeds' centres. "Coming next" is a metro of METROS with no live local feed: the 10 metros Holler is going deep in are the codebase's
 * own list, and nothing else is promised.
 */

export type FeedKind = 'permit' | '311' | 'violation' | 'inspection' | 'business' | 'event-permit' | 'bid';
export const FEED_KINDS: readonly FeedKind[] = ['permit', '311', 'violation', 'inspection', 'business', 'event-permit', 'bid'];

/** The filter chips: records grouped the way the design groups them. */
export type FeedGroup = 'permit' | 'civic' | 'business' | 'event' | 'bid';
export const FEED_GROUPS: readonly FeedGroup[] = ['permit', 'civic', 'business', 'event', 'bid'];
export const GROUP_OF: Record<FeedKind, FeedGroup> = {
  permit: 'permit',
  '311': 'civic',
  violation: 'civic',
  inspection: 'civic',
  business: 'business',
  'event-permit': 'event',
  bid: 'bid',
};

export type PlaceType = 'live' | 'soon' | 'bids';

export interface FeedInput {
  id: string;
  /** The dataset's own place name ("Chicago", "DeKalb County"). */
  city: string;
  state: string;
  kind: FeedKind;
  lat: number;
  lon: number;
}

export interface CoverageFeed {
  id: string;
  kind: FeedKind;
  /** The dataset's own place name. */
  area: string;
  state: string;
  /** The source is delayed, degraded or unavailable right now. */
  behind: boolean;
}

export interface CoveragePlace {
  /** Stable key, also the list row's anchor: "metro-atlanta", "place-cambridge-ma". */
  key: string;
  type: PlaceType;
  /** Metro id when the place is one of the 10 metros. */
  metro: string | null;
  /** Display name without the state ("Atlanta" for a metro, "Mecklenburg County"). */
  name: string;
  /** The states the place's feeds are in (a coming-next metro: its own states). */
  states: string[];
  lat: number;
  lon: number;
  /** Point on the 975 x 610 map (lib/coverage/projection.ts). */
  x: number;
  y: number;
  feeds: CoverageFeed[];
  kinds: FeedKind[];
  groups: FeedGroup[];
  /** Live local feeds (bids not counted). Sets the pin size. */
  localFeeds: number;
}

export interface StateEntry {
  state: string;
  lastRecordAt: string | null;
}

/**
 * A feed counts as storing records when its newest record is at most this many days old. Not the stale-source rule's 5 days
 * (lib/signals/health.ts STALE_NO_NEW_DAYS): that rule is behind its own switch, covers permits and 311 only, and flags a feed that is
 * merely slow (a quiet permit office goes a week without a new row). A month without one record means the feed is not working.
 */
export const LIVE_RECORD_DAYS = 30;
const DAY_MS = 86_400_000;

export interface CoverageInputs {
  feeds: readonly FeedInput[];
  bids: readonly (FeedInput & { probation?: boolean })[];
  bidsOn: boolean;
  /** Source states by id, or null when they could not be read. */
  states: Readonly<Record<string, StateEntry | undefined>> | null;
  /** The clock (ms) the newest record dates are measured against. */
  now: number;
}

export interface CoverageModel {
  places: CoveragePlace[];
  /** False when the source states could not be read: every switched-on feed is listed. */
  statusKnown: boolean;
  totals: { live: number; feeds: number; soon: number; bids: number };
  /** States with at least one live place (shaded on the map). */
  liveStates: string[];
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Is this source storing records: set up, with a newest record dated within LIVE_RECORD_DAYS of `now`? Unknown states (null) leave the
 * switched-on list as it is.
 */
export function storing(id: string, states: CoverageInputs['states'], now: number): boolean {
  if (states === null) return true;
  const s = states[id];
  if (!s || s.state === 'not_set_up' || typeof s.lastRecordAt !== 'string') return false;
  const at = Date.parse(s.lastRecordAt);
  return Number.isFinite(at) && now - at <= LIVE_RECORD_DAYS * DAY_MS;
}

function behind(id: string, states: CoverageInputs['states']): boolean {
  const s = states?.[id];
  return !!s && isBehind(s.state as SourceState);
}

interface Bucket {
  key: string;
  metro: string | null;
  name: string;
  points: { lat: number; lon: number }[];
  feeds: CoverageFeed[];
}

export function buildCoverage(input: CoverageInputs): CoverageModel {
  const { states } = input;
  const buckets = new Map<string, Bucket>();
  const bucketFor = (f: FeedInput): Bucket => {
    const metro = metroFor(f.lat, f.lon, f.state);
    const key = metro ? `metro-${metro}` : `place-${slugify(f.city)}-${f.state.toLowerCase()}`;
    let b = buckets.get(key);
    if (!b) {
      b = { key, metro, name: metro ? (METROS.find((m) => m.id === metro)?.label ?? f.city) : f.city, points: [], feeds: [] };
      buckets.set(key, b);
    }
    return b;
  };

  const seen = new Set<string>();
  for (const f of input.feeds) {
    if (seen.has(f.id) || !Number.isFinite(f.lat) || !Number.isFinite(f.lon)) continue;
    if (f.kind === 'bid' || !storing(f.id, states, input.now)) continue;
    seen.add(f.id);
    const b = bucketFor(f);
    b.points.push({ lat: f.lat, lon: f.lon });
    b.feeds.push({ id: f.id, kind: f.kind, area: f.city, state: f.state, behind: behind(f.id, states) });
  }
  if (input.bidsOn && states !== null) {
    for (const f of input.bids) {
      if (seen.has(f.id) || f.probation || !Number.isFinite(f.lat) || !Number.isFinite(f.lon) || !storing(f.id, states, input.now)) continue;
      seen.add(f.id);
      const b = bucketFor(f);
      if (b.feeds.every((x) => x.kind === 'bid')) b.points.push({ lat: f.lat, lon: f.lon });
      b.feeds.push({ id: f.id, kind: 'bid', area: f.city, state: f.state, behind: behind(f.id, states) });
    }
  }

  const places: CoveragePlace[] = [];
  for (const b of buckets.values()) {
    const m = b.metro ? METROS.find((x) => x.id === b.metro) : undefined;
    const local = b.feeds.filter((f) => f.kind !== 'bid');
    const type: PlaceType = local.length > 0 ? 'live' : m ? 'soon' : 'bids';
    // A live place's own feeds decide where it sits: the metro centre for a metro, else the mean of its local feeds' centres.
    const pts = local.length > 0 ? b.points.slice(0, local.length) : b.points;
    const centre = m ? m.center : { lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lon: pts.reduce((s, p) => s + p.lon, 0) / pts.length };
    places.push(placeOf(b, type, centre, m?.states));
  }
  for (const m of METROS) {
    if (buckets.has(`metro-${m.id}`)) continue;
    places.push(placeOf({ key: `metro-${m.id}`, metro: m.id, name: m.label, points: [], feeds: [] }, 'soon', m.center, m.states));
  }

  const order: Record<PlaceType, number> = { live: 0, soon: 1, bids: 2 };
  places.sort((a, b) => order[a.type] - order[b.type] || b.localFeeds - a.localFeeds || a.name.localeCompare(b.name));
  const live = places.filter((p) => p.type === 'live');
  return {
    places,
    statusKnown: states !== null,
    totals: {
      live: live.length,
      feeds: live.reduce((s, p) => s + p.localFeeds, 0),
      soon: places.filter((p) => p.type === 'soon').length,
      bids: places.reduce((s, p) => s + p.feeds.filter((f) => f.kind === 'bid').length, 0),
    },
    liveStates: [...new Set(live.flatMap((p) => p.feeds.filter((f) => f.kind !== 'bid').map((f) => f.state)))].sort(),
  };
}

function placeOf(b: Bucket, type: PlaceType, centre: { lat: number; lon: number }, metroStates?: readonly string[]): CoveragePlace {
  const xy = projectUs(centre.lat, centre.lon) ?? [0, 0];
  const kinds = FEED_KINDS.filter((k) => b.feeds.some((f) => f.kind === k));
  const feedStates = [...new Set(b.feeds.map((f) => f.state))];
  // A coming-next metro shows its own states; a live one the states its feeds are in, in the metro's order when it is a metro.
  const states = type === 'soon' && metroStates ? [...metroStates] : metroStates ? metroStates.filter((s) => feedStates.includes(s)) : feedStates;
  return {
    key: b.key,
    type,
    metro: b.metro,
    name: b.name,
    states: states.length ? states : feedStates,
    lat: centre.lat,
    lon: centre.lon,
    x: xy[0],
    y: xy[1],
    feeds: [...b.feeds].sort((a, c) => FEED_KINDS.indexOf(a.kind) - FEED_KINDS.indexOf(c.kind) || a.area.localeCompare(c.area)),
    kinds,
    groups: FEED_GROUPS.filter((g) => kinds.some((k) => GROUP_OF[k] === g)),
    localFeeds: b.feeds.filter((f) => f.kind !== 'bid').length,
  };
}
