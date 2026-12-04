import type { DictKey } from '@/lib/i18n';
import { sourceLabelParts } from '@/lib/signals/source-label-i18n';
import type { SourceState } from '@/lib/signals/source-state';

/**
 * Round 49: "What Holler reads here", per launch market. Pure: the caller (lib/showcase/load.ts) passes the registry, the place of each
 * source, the source states and the retired list; nothing here reads the database, the clock or an env variable.
 *
 * WHAT IS LISTED. Every registered adapter (lib/signals/registry.ts ALL_ADAPTERS) whose own place (lib/admin/metros.ts sourcePlaces, the
 * dataset's city and state or county anchor) is in one of the launch markets. National feeds (weather, storm reports, federal bids) have no
 * place and are not listed. A source added to the registry and to sourcePlaces (tests/admin/metros.test.ts makes every new adapter pick a
 * place or the national list) appears here with no other change.
 *
 * STATUS, from the same source states the daily health email prints (lib/signals/source-state.ts computeSourceStates over
 * holler_source_health and holler_scan_runs), never from record counts:
 *   reading   not on probation, claimed as coverage the way the rest of the site claims it (lib/signals/capabilities.ts
 *             enabledDatasets for a city or county record feed: verified, not coverageClaim false, Carto only with
 *             HOLLER_CARTO_COVERAGE_ENABLED), and healthy. Only "healthy" is ever "Reading now" (round 49 review P1-1).
 *   behind    claimed and live, but delayed (no successful run for more than 2 cadences): "Behind schedule", never "Reading now".
 *   testing   on probation (samples only, never in alerts), or live but not claimed as coverage here (DC 311, Philadelphia while the
 *             Carto coverage switch is off), and healthy or delayed.
 *   paused    degraded or unavailable, or retired upstream (lib/signals/retired-sources.ts, while HOLLER_RETIRED_FEEDS_ENABLED is on).
 *   next      in the registry, built, but not set up: a switch or key it needs is off. Nothing else is ever called "coming next".
 * A source with no known state is left out: no state, no claim.
 */

export const LAUNCH_MARKETS = ['new-york', 'chicago', 'philadelphia', 'washington-dc'] as const;
export type MarketId = (typeof LAUNCH_MARKETS)[number];

export function isLaunchMarket(id: string | null | undefined): id is MarketId {
  return typeof id === 'string' && (LAUNCH_MARKETS as readonly string[]).includes(id);
}

export type ShowcaseGroup = 'permit' | 'sale' | '311' | 'violation' | 'inspection' | 'business' | 'event' | 'bid' | 'other';
export const SHOWCASE_GROUPS: readonly ShowcaseGroup[] = ['permit', 'sale', '311', 'violation', 'inspection', 'business', 'event', 'bid', 'other'];

export type ShowcaseStatus = 'reading' | 'behind' | 'testing' | 'paused' | 'next';
export const SHOWCASE_STATUSES: readonly ShowcaseStatus[] = ['reading', 'behind', 'testing', 'paused', 'next'];

export interface ShowcaseAdapter {
  id: string;
  label: string;
  kind: string;
  probation: boolean;
  sourceUrl: string;
  /**
   * Claimed as coverage the way the rest of the site claims it: a city or county record feed only while it is in
   * lib/signals/capabilities.ts enabledDatasets(); any other adapter (sales, bids) by its own probation flag alone.
   */
  claimed: boolean;
}

export interface ShowcaseStateEntry {
  state: SourceState | string;
}

export interface ShowcaseInputs {
  adapters: readonly ShowcaseAdapter[];
  /** Source id to metro id (null or absent: outside the metros or national). */
  places: ReadonlyMap<string, string | null>;
  /** Source states by id; null when they could not be read (then nothing is listed). */
  states: Readonly<Record<string, ShowcaseStateEntry | undefined>> | null;
  /** Sources retired upstream right now. */
  retired: ReadonlySet<string>;
  /** New records stored per source in the last 14 days (holler_scan_runs.inserted), or null when not read. */
  records14d: Readonly<Record<string, number>> | null;
}

export interface ShowcaseSource {
  id: string;
  market: MarketId;
  group: ShowcaseGroup;
  status: ShowcaseStatus;
  /** "<Place> open data: <type>" parts, or null (the label is shown as it is). */
  parts: { place: string; typeKey: DictKey } | null;
  label: string;
  url: string;
  /** New records stored in the last 14 days. Only for a source that is reading now, and only from a real read. */
  records14d: number | null;
}

const GROUP_OF_TYPE: Partial<Record<DictKey, ShowcaseGroup>> = {
  'srcl.type.permits': 'permit',
  'srcl.type.occupancy': 'permit',
  'srcl.type.sales': 'sale',
  'srcl.type.311': '311',
  'srcl.type.violations': 'violation',
  'srcl.type.hpd_heat': 'violation',
  'srcl.type.inspections': 'inspection',
  'srcl.type.business': 'business',
  'srcl.type.sales_permits': 'business',
  'srcl.type.liquor_pending': 'business',
  'srcl.type.liquor': 'business',
  'srcl.type.events': 'event',
  'srcl.type.bids': 'bid',
};

/** The kind of record a source carries: its label's type, else its id and registry kind. */
export function groupOf(a: Pick<ShowcaseAdapter, 'id' | 'kind'>, typeKey: DictKey | null): ShowcaseGroup {
  const byType = typeKey ? GROUP_OF_TYPE[typeKey] : undefined;
  if (byType) return byType;
  const id = a.id.toLowerCase();
  if (id.startsWith('bids-') || id.includes('-bids') || a.kind === 'contract') return 'bid';
  if (id.includes('-sales')) return 'sale';
  if (id.endsWith('-311')) return '311';
  if (id.includes('violation')) return 'violation';
  if (a.kind === 'permit') return 'permit';
  return 'other';
}

export function statusOf(
  a: Pick<ShowcaseAdapter, 'id' | 'probation' | 'claimed'>,
  st: ShowcaseStateEntry | undefined,
  retired: ReadonlySet<string>,
): ShowcaseStatus | null {
  if (retired.has(a.id)) return 'paused';
  if (!st) return null;
  switch (st.state) {
    case 'not_set_up':
      return 'next';
    case 'degraded':
    case 'unavailable':
      return 'paused';
    case 'delayed':
      return a.probation || !a.claimed ? 'testing' : 'behind';
    case 'healthy':
      return a.probation || !a.claimed ? 'testing' : 'reading';
    default:
      // A state this code does not know is never a claim.
      return null;
  }
}

export function buildShowcase(input: ShowcaseInputs): Record<MarketId, ShowcaseSource[]> {
  const out = Object.fromEntries(LAUNCH_MARKETS.map((m) => [m, [] as ShowcaseSource[]])) as Record<MarketId, ShowcaseSource[]>;
  if (!input.states) return out;
  const seen = new Set<string>();
  for (const a of input.adapters) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const market = input.places.get(a.id);
    if (!isLaunchMarket(market)) continue;
    const status = statusOf(a, input.states[a.id], input.retired);
    if (!status) continue;
    const parts = sourceLabelParts(a.id);
    const rec = input.records14d?.[a.id];
    out[market].push({
      id: a.id,
      market,
      group: groupOf(a, parts?.typeKey ?? null),
      status,
      parts,
      label: a.label,
      url: a.sourceUrl,
      records14d: status === 'reading' && typeof rec === 'number' && Number.isFinite(rec) ? rec : null,
    });
  }
  for (const m of LAUNCH_MARKETS) {
    out[m].sort(
      (x, y) =>
        SHOWCASE_GROUPS.indexOf(x.group) - SHOWCASE_GROUPS.indexOf(y.group) ||
        SHOWCASE_STATUSES.indexOf(x.status) - SHOWCASE_STATUSES.indexOf(y.status) ||
        x.label.localeCompare(y.label) ||
        x.id.localeCompare(y.id),
    );
  }
  return out;
}
