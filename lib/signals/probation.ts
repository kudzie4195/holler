import { isSchemaMismatch } from './schema-check';
import { isProbationNote } from './probation-note';
import { SOCRATA_DATASETS } from './adapters/socrata-datasets';
import { ARCGIS_DATASETS } from './adapters/arcgis-datasets';
import { CARTO_DATASETS } from './adapters/carto-datasets';
import { DC_SALES, SALES_DATASETS } from './adapters/sales-datasets';
import { HOUSTON_PERMITS_DS } from './adapters/houston-permits-config';
import { PAGE_WATCH_DATASETS } from './adapters/page-watch-datasets';
import { ARLINGTONVA_PERMITS_DS } from './adapters/odata-arlingtonva-config';
import { nycHeatLive } from './launch-switches';
import { ARLINGTONVA_SALES_DS, ARLINGTONVA_STOPWORK_DS } from './adapters/odata-arlingtonva-more-config';
import { PG_MOMENTUM_DS } from './adapters/pgcounty-momentum-config';
import { CHICAGO_CONTRACTS_DS, NYC_CONTRACTS_DS } from './adapters/contracts-ending-config';
import { R48_SOCRATA_DATASETS, VOLUME_ONLY_SOURCES } from './adapters/r48-socrata-datasets';

const PAGE_WATCH_IDS: ReadonlySet<string> = new Set(PAGE_WATCH_DATASETS.map((d) => d.id));

/**
 * Source probation, the owner's view (round 19 COVERAGE). The storage side is lib/signals/samples.ts and the scan side lib/signals/run.ts
 * (a probation adapter's rows go to holler_source_samples only). This module lists the probation sources for GET /api/admin/sources,
 * with the health state each one is in, so a source whose columns do not match ("schema mismatch: expected ISSUEDATE") is visible to the
 * owner instead of silently storing nothing. Pure: rows in, rows out.
 */

export type ProbationPlatform = 'socrata' | 'arcgis' | 'carto' | 'html' | 'page-watch' | 'odata';

/** One source added by round 19 COVERAGE: where it is, what it can carry, and how sure the schema is (COVERAGE-research.md tags). */
export interface CoverageSource {
  id: string;
  metro: 'dallas-fort-worth' | 'houston' | 'miami' | 'phoenix' | 'new-york' | 'los-angeles' | 'washington-dc';
  platform: ProbationPlatform;
  endpoint: string;
  offers: { contractor: boolean; value: boolean; coordinates: 'geometry' | 'lat/lon columns' | 'zip centroid'; status: boolean };
  /** Research tag of the column names: O opened, 3P third party, A assumed. */
  schemaTag: 'O' | '3P' | 'A';
  /**
   * The label lib/signals/lead-rules.ts SOURCE_DEFAULTS should give it at integration (this unit may not edit lead-rules.ts). Same
   * defaults as the existing sources of the same kind: a permit coming_soon, a code violation act_now, a 311 request coming_soon.
   */
  label: 'coming_soon' | 'act_now';
}

export const COVERAGE_R19_SOURCES: readonly CoverageSource[] = [
  {
    id: 'socrata-dallas-permits', metro: 'dallas-fort-worth', platform: 'socrata', endpoint: 'https://www.dallasopendata.com/resource/e7gq-4sah.json',
    offers: { contractor: true, value: true, coordinates: 'zip centroid', status: false }, schemaTag: '3P', label: 'coming_soon',
  },
  {
    id: 'arcgis-arlington-permits', metro: 'dallas-fort-worth', platform: 'arcgis', endpoint: 'https://gis2.arlingtontx.gov/agsext2/rest/services/OpenData/OD_Property/MapServer/1',
    offers: { contractor: false, value: true, coordinates: 'geometry', status: true }, schemaTag: 'O', label: 'coming_soon',
  },
  {
    id: 'arcgis-miamidade-permits', metro: 'miami', platform: 'arcgis', endpoint: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/ArcGIS/rest/services/miamidade_permit_data/FeatureServer/0',
    offers: { contractor: true, value: true, coordinates: 'geometry', status: true }, schemaTag: '3P', label: 'coming_soon',
  },
  {
    id: 'arcgis-miamidade-violations', metro: 'miami', platform: 'arcgis', endpoint: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/ArcGIS/rest/services/CodeComplianceViolation_Open_View/FeatureServer/0',
    offers: { contractor: false, value: false, coordinates: 'geometry', status: true }, schemaTag: '3P', label: 'act_now',
  },
  {
    id: 'arcgis-miamidade-building-violations', metro: 'miami', platform: 'arcgis', endpoint: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/ArcGIS/rest/services/BuildingViolation_gdb/FeatureServer/0',
    offers: { contractor: false, value: false, coordinates: 'geometry', status: false }, schemaTag: '3P', label: 'act_now',
  },
  {
    id: 'arcgis-phoenix-permits', metro: 'phoenix', platform: 'arcgis', endpoint: 'https://mapportal.phoenix.gov/pds/rest/services/ShapePHX/ShapePHXPermitsPoints/MapServer/0',
    offers: { contractor: false, value: false, coordinates: 'geometry', status: true }, schemaTag: 'O', label: 'coming_soon',
  },
  {
    id: 'arcgis-tempe-permits', metro: 'phoenix', platform: 'arcgis', endpoint: 'https://services.arcgis.com/lQySeXwbBg53XWDi/arcgis/rest/services/building_permits/FeatureServer/0',
    offers: { contractor: true, value: true, coordinates: 'lat/lon columns', status: true }, schemaTag: 'A', label: 'coming_soon',
  },
  {
    id: 'arcgis-houston-311', metro: 'houston', platform: 'arcgis', endpoint: 'https://mycity2.houstontx.gov/pubgis01/rest/services/311/D365_SR311_PROD/MapServer/0',
    offers: { contractor: false, value: false, coordinates: 'lat/lon columns', status: true }, schemaTag: 'O', label: 'coming_soon',
  },
];

/**
 * Round 20 VIOL: violation and building-problem 311 feeds, all on probation and schema-unverified (lib/signals/adapters/viol-datasets.ts).
 * Their intended label per trade, expected rows a week and call path are in lib/signals/proposed-labels.ts (PROPOSED_LABELS), which the
 * SCORE unit imports; they get NO SOURCE_DEFAULTS entry this round. Same probe and promotion path as round 19 coverage.
 */
export interface ViolSource {
  id: string;
  metro: 'new-york' | 'washington-dc' | 'phoenix';
  platform: 'socrata' | 'arcgis';
  endpoint: string;
  /** Research tag of the column names (VIOL-research.md): O opened, 3P third party, A assumed. */
  schemaTag: 'O' | '3P' | 'A';
}

export const VIOL_R20_SOURCES: readonly ViolSource[] = [
  { id: 'socrata-nyc-hpd-violations', metro: 'new-york', platform: 'socrata', endpoint: 'https://data.cityofnewyork.us/resource/wvxf-dwi5.json', schemaTag: 'O' },
  { id: 'socrata-nyc-rodent-violations', metro: 'new-york', platform: 'socrata', endpoint: 'https://data.cityofnewyork.us/resource/p937-wjvj.json', schemaTag: '3P' },
  { id: 'socrata-montgomery-violations', metro: 'washington-dc', platform: 'socrata', endpoint: 'https://data.montgomerycountymd.gov/resource/k9nj-z35d.json', schemaTag: '3P' },
  { id: 'arcgis-phoenix-violations', metro: 'phoenix', platform: 'arcgis', endpoint: 'https://maps.phoenix.gov/pub/rest/services/Public/NSD_Property_Maintenance/MapServer/0', schemaTag: 'A' },
  { id: 'arcgis-dc-311', metro: 'washington-dc', platform: 'arcgis', endpoint: 'https://maps2.dcgis.dc.gov/DCGIS/rest/services/DCGIS_DATA/ServiceRequests/MapServer/13', schemaTag: 'O' },
];

/**
 * Round 20 NEXT: the new-business, Houston permit and certificate-of-occupancy sources (lib/signals/adapters/next-datasets.ts and
 * houston-permits.ts), with the label each should get in SOURCE_DEFAULTS at promotion: a new business coming_soon (like the live business
 * feeds), a permit or a certificate of occupancy coming_soon. The per-trade proposal is lib/signals/proposed-labels.ts.
 */
export const NEXT_R20_SOURCES: readonly CoverageSource[] = [
  {
    id: 'socrata-txsales-dallas-business', metro: 'dallas-fort-worth', platform: 'socrata', endpoint: 'https://data.texas.gov/resource/jrea-zgmq.json',
    offers: { contractor: false, value: false, coordinates: 'zip centroid', status: false }, schemaTag: 'A', label: 'coming_soon',
  },
  {
    id: 'socrata-txsales-houston-business', metro: 'houston', platform: 'socrata', endpoint: 'https://data.texas.gov/resource/jrea-zgmq.json',
    offers: { contractor: false, value: false, coordinates: 'zip centroid', status: false }, schemaTag: 'A', label: 'coming_soon',
  },
  {
    id: 'socrata-tabc-dallas-business', metro: 'dallas-fort-worth', platform: 'socrata', endpoint: 'https://data.texas.gov/resource/mxm5-tdpj.json',
    offers: { contractor: false, value: false, coordinates: 'zip centroid', status: false }, schemaTag: 'A', label: 'coming_soon',
  },
  {
    id: 'socrata-tabc-houston-business', metro: 'houston', platform: 'socrata', endpoint: 'https://data.texas.gov/resource/mxm5-tdpj.json',
    offers: { contractor: false, value: false, coordinates: 'zip centroid', status: false }, schemaTag: 'A', label: 'coming_soon',
  },
  {
    id: 'html-houston-permits', metro: 'houston', platform: 'html', endpoint: 'https://www.houstontx.gov/planning/Publications/listsrv/WebeReport.html',
    offers: { contractor: false, value: false, coordinates: 'zip centroid', status: false }, schemaTag: 'O', label: 'coming_soon',
  },
  {
    id: 'arcgis-miamidade-business', metro: 'miami', platform: 'arcgis', endpoint: 'https://gisweb.miamidade.gov/arcgis/rest/services/BusinessTracker/MapServer/0',
    offers: { contractor: false, value: false, coordinates: 'lat/lon columns', status: false }, schemaTag: 'O', label: 'coming_soon',
  },
  {
    id: 'arcgis-phoenix-liquor-business', metro: 'phoenix', platform: 'arcgis', endpoint: 'https://maps.phoenix.gov/pub/rest/services/public/LIQUOR_RACMap/MapServer/11',
    offers: { contractor: false, value: false, coordinates: 'geometry', status: false }, schemaTag: 'A', label: 'coming_soon',
  },
  {
    id: 'socrata-la-occupancy-permits', metro: 'los-angeles', platform: 'socrata', endpoint: 'https://data.lacity.org/resource/3f9m-afei.json',
    offers: { contractor: true, value: false, coordinates: 'lat/lon columns', status: false }, schemaTag: '3P', label: 'coming_soon',
  },
  {
    id: 'socrata-nyc-occupancy-permits', metro: 'new-york', platform: 'socrata', endpoint: 'https://data.cityofnewyork.us/resource/pkdm-hqz6.json',
    offers: { contractor: false, value: false, coordinates: 'lat/lon columns', status: false }, schemaTag: '3P', label: 'coming_soon',
  },
  // arcgis-dc-occupancy-permits: LIVE since 2026-12-01 (owner read the samples); label in lead-rules.ts SOURCE_DEFAULTS.
];

/**
 * Round 41: Philadelphia 311 (lib/signals/adapters/carto-datasets.ts carto-phl-311), on probation, schema-unverified (Open311 column names
 * assumed) and fetched only while HOLLER_PHL_311_ENABLED is on. Its proposed label is in lib/signals/proposed-labels.ts (311 city work is
 * context, like arcgis-dc-311); it gets a SOURCE_DEFAULTS entry only at promotion.
 */
export const LAUNCH_R41_SOURCES: readonly string[] = ['carto-phl-311'];

/**
 * Round 45: Arlington County, Virginia permits (lib/signals/adapters/odata-arlingtonva.ts), on probation, fetched only while
 * HOLLER_ARLINGTONVA_PERMITS_ENABLED is on. It gets a SOURCE_DEFAULTS label (coming_soon, like every permit feed) only at promotion.
 */
export const LAUNCH_R45_SOURCES: readonly string[] = [ARLINGTONVA_PERMITS_DS.id];
/**
 * Round 48: launch-market feeds, second batch (lib/signals/r48-switches.ts), all on probation, each fetched only while its own switch is on.
 * None gets a SOURCE_DEFAULTS label until promotion. Not a Socrata, ArcGIS or sale config entry (those are listed from their configs):
 * DC sales (a sale entry kept apart from the round 20 set), the PG Momentum layer, the two Arlington VA feeds, the two contract feeds and the Fairfax upload.
 */
export const LAUNCH_R48_OTHER = [DC_SALES, PG_MOMENTUM_DS, ARLINGTONVA_STOPWORK_DS, ARLINGTONVA_SALES_DS, CHICAGO_CONTRACTS_DS, NYC_CONTRACTS_DS, { id: 'upload-fairfax-permits', city: 'Fairfax County', state: 'VA', countyAnchor: { lat: 38.8462, lon: -77.3064 }, probation: true as const }];
export const LAUNCH_R48_SOURCES: readonly string[] = [...R48_SOCRATA_DATASETS.map((d) => d.id), ...LAUNCH_R48_OTHER.map((d) => d.id)];
/** Where each round 48 source is promoted (the probation overview's "promote" line). */
const R48_PROMOTE_FILE: Record<string, string> = {
  ...Object.fromEntries(R48_SOCRATA_DATASETS.map((d) => [d.id, 'lib/signals/adapters/r48-socrata-datasets.ts'])),
  'arcgis-dc-sales': 'lib/signals/adapters/sales-datasets.ts (DC_SALES)',
  'arcgis-pgcounty-momentum-permits': 'lib/signals/adapters/pgcounty-momentum.ts (PG_MOMENTUM_BASE and buildPgMomentumAdapter)',
  'odata-arlingtonva-stop-work': 'lib/signals/adapters/odata-arlingtonva-more.ts (buildAdapter)',
  'odata-arlingtonva-sales': 'lib/signals/adapters/odata-arlingtonva-more.ts (buildAdapter)',
  'contracts-chicago-ending': 'lib/signals/adapters/contracts-ending.ts (buildChicagoAdapter)',
  'contracts-nyc-ending': 'lib/signals/adapters/contracts-ending.ts (buildNycAdapter)',
  'upload-fairfax-permits': 'lib/signals/adapters/upload-fairfax.ts (buildFairfaxUploadAdapter)',
};

/** Round 45: NYC HPD heat (socrata-nyc-hpd-heat) is pending only while HOLLER_NYC_HEAT_LIVE is off (on: live, with a SOURCE_DEFAULTS entry). */
export const NYC_HEAT_PENDING: readonly string[] = nycHeatLive() ? [] : ['socrata-nyc-hpd-heat'];

/**
 * Sources that are registered but have no SOURCE_DEFAULTS entry yet, because lib/signals/lead-rules.ts belongs to another unit this round.
 * tests/signals/lead-rules.test.ts lets ONLY these ids, and only while they are on probation, go without an entry (they reach no member,
 * so no label is ever computed for them). At integration: add each id with COVERAGE_R19_SOURCES[].label to SOURCE_DEFAULTS.
 */
export const LABEL_PENDING_INTEGRATION: readonly string[] = [
  ...COVERAGE_R19_SOURCES.map((s) => s.id),
  ...VIOL_R20_SOURCES.map((s) => s.id),
  ...NEXT_R20_SOURCES.map((s) => s.id),
  ...LAUNCH_R41_SOURCES,
  ...LAUNCH_R45_SOURCES,
  ...LAUNCH_R48_SOURCES,
  ...NYC_HEAT_PENDING,
  // Round 20 page watch: proposed labels in lib/signals/proposed-labels.ts (urgent when due 3+ days out, else heads-up), not yet in lead-rules.ts.
  ...PAGE_WATCH_DATASETS.filter((d) => d.verified && d.probation).map((d) => d.id),
];

/**
 * Round 20 SALES: the property sale sources (lib/signals/adapters/sales-datasets.ts), all on probation and schema-unverified. Their
 * proposed labels are in lib/signals/proposed-labels-sales.ts (never in SOURCE_DEFAULTS until promotion), and the owner probes each with
 * /api/admin/coverage-probe like a coverage source.
 */
export const SALE_SOURCE_IDS: readonly string[] = SALES_DATASETS.map((d) => d.id);

/** The owner's probe for a coverage source (Bearer CRON_SECRET only). */
export function coverageProbePath(id: string): string {
  return `/api/admin/coverage-probe?source=${encodeURIComponent(id)}`;
}

export interface ProbationHealthLite {
  source: string;
  last_run_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  /** Newest record date the source ever returned (null: it has never returned a row). */
  last_record_at?: string | null;
}

/** The latest holler_scan_runs row of a source (error column only): carries a probation note such as "row cap reached". */
export interface ProbationRunLite {
  source: string;
  started_at: string | null;
  error: string | null;
}

export interface ProbationRow {
  id: string;
  /** Always true: listed here only while on probation. */
  probation: true;
  metro: string | null;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  /**
   * Review P2-C/D/F: a broken source never reads "ok".
   *   not_run          no scan has recorded it yet (or the samples table is missing, which skips it)
   *   timeout          the last run was cut off by the scan's time limit (round 20: shown apart from other errors)
   *   schema_mismatch  the expected id, date or flag column is missing, or the date is unreadable (lastError says which)
   *   not_json         the portal answered 200 with an HTML page or an empty body
   *   no_recent_rows   rows came back, but none in the age window (lastError names the newest date)
   *   error            any other failure (HTTP status, unreadable field list ...)
   *   no_rows          ran without error but has never returned a row
   *   row_cap          worked, but the last run read a full page: older rows in the window were not read (note says so)
   *   ok               the last run worked and the source has returned rows
   */
  check:
    | 'not_run'
    | 'ok'
    | 'schema_mismatch'
    | 'not_json'
    | 'no_recent_rows'
    | 'error'
    | 'no_rows'
    | 'row_cap'
    // Round 20 page watch (lib/signals/adapters/page-watch.ts): the page's robots.txt forbids the path, the answer was not an HTML page,
    // the parser read zero rows from a page that has a table or list, the fetch timed out (any probation source since round 20), or the
    // listing is the same as last stored.
    | 'robots_disallowed'
    | 'not_html'
    | 'parser_mismatch'
    | 'parse_timeout'
    | 'timeout'
    | 'unchanged';
  /** The latest run's probation note (row cap), when there is one. */
  note?: string;
  /** Coverage sources only: the probe to run before promoting it. */
  probe?: string;
  /** Where to remove the flag to promote it. */
  promote: string;
}

const PROMOTE_FILE: Record<ProbationPlatform, string> = {
  socrata: 'lib/signals/adapters/socrata-datasets.ts',
  'page-watch': 'lib/signals/adapters/page-watch-datasets.ts',
  arcgis: 'lib/signals/adapters/coverage-datasets.ts',
  carto: 'lib/signals/adapters/carto-datasets.ts and buildCartoAdapter (lib/signals/adapters/carto.ts)',
  html: 'lib/signals/adapters/houston-permits.ts (HOUSTON_PERMITS_DS and buildHoustonPermitsAdapter)',
  odata: 'lib/signals/adapters/odata-arlingtonva.ts (BASE and buildArlingtonVaAdapter)',
};

/** Round 20 NEXT: where a NEXT_R20_SOURCES entry is promoted. */
const NEXT_PROMOTE_FILE: Record<ProbationPlatform, string> = { ...PROMOTE_FILE, socrata: 'lib/signals/adapters/next-datasets.ts', arcgis: 'lib/signals/adapters/next-datasets.ts' };

function platformOf(id: string): ProbationPlatform | null {
  if (PAGE_WATCH_IDS.has(id)) return 'page-watch';
  if (id.startsWith('socrata-')) return 'socrata';
  if (id.startsWith('arcgis-')) return 'arcgis';
  if (id.startsWith('carto-')) return 'carto';
  if (id.startsWith('html-')) return 'html';
  if (id.startsWith('odata-')) return 'odata';
  return null;
}

/** Every registered probation source with its last recorded run (holler_source_health), sorted by id. */
/** The check state of one probation source from its health row and its latest scan_runs row (see ProbationRow.check). */
export function probationCheck(h: ProbationHealthLite | undefined, lastRun?: ProbationRunLite): ProbationRow['check'] {
  if (!h || !h.last_run_at) return 'not_run';
  const e = h.last_error;
  if (e) {
    if (isSchemaMismatch(e)) return 'schema_mismatch';
    // Round 20 page watch: its own check states (the other probation sources keep their round-19 states).
    if (PAGE_WATCH_IDS.has(h.source)) {
      if (/\brobots_disallowed\b/.test(e)) return 'robots_disallowed';
      if (/\bnot_html\b/.test(e)) return 'not_html';
      if (/\bparser_mismatch\b/.test(e)) return 'parser_mismatch';
      if (/\bparse_timeout\b/.test(e)) return 'parse_timeout';
      if (/\bnot_json\b/.test(e)) return 'not_json';
      if (e.trim() === 'timeout' || /: timeout\b/.test(e)) return 'timeout';
    }
    if (/empty response body|response was not JSON/.test(e)) return 'not_json';
    if (/no rows in the last \d+ days/.test(e)) return 'no_recent_rows';
    // Round 20: the scan writes exactly "timeout" when a source runs past its limit (run.ts TimeoutError); a sale source that cut a
    // request off itself writes "error: <id>: timeout".
    if (/(^|: )timeout$/.test(e.trim())) return 'timeout';
    return 'error';
  }
  if (!h.last_record_at) return 'no_rows';
  if (lastRun && isProbationNote(lastRun.error) && /row cap reached/.test(lastRun.error ?? '')) return 'row_cap';
  if (lastRun && PAGE_WATCH_IDS.has(h.source) && isProbationNote(lastRun.error) && /\bunchanged\b/.test(lastRun.error ?? '')) return 'unchanged';
  return 'ok';
}

export function probationOverview(
  adapters: ReadonlyArray<{ id: string; probation?: boolean }>,
  health: readonly ProbationHealthLite[],
  metroOf: (id: string) => string | null,
  lastRuns: readonly ProbationRunLite[] = [],
): ProbationRow[] {
  const by = new Map(health.map((h) => [h.source, h]));
  const runBy = new Map<string, ProbationRunLite>();
  for (const r of lastRuns) {
    const prev = runBy.get(r.source);
    if (!prev || (r.started_at ?? '') > (prev.started_at ?? '')) runBy.set(r.source, r);
  }
  const viol = new Set(VIOL_R20_SOURCES.map((s) => s.id));
  const next = new Set(NEXT_R20_SOURCES.map((s) => s.id));
  const coverage = new Set([...COVERAGE_R19_SOURCES.map((s) => s.id), ...viol, ...SALE_SOURCE_IDS, ...next, ...PAGE_WATCH_IDS]);
  return adapters
    .filter((a) => a.probation)
    .map((a) => {
      const h = by.get(a.id);
      const run = runBy.get(a.id);
      const check = probationCheck(h, run);
      const platform = platformOf(a.id);
      const file = R48_PROMOTE_FILE[a.id]
        ? R48_PROMOTE_FILE[a.id]
        : viol.has(a.id)
        ? 'lib/signals/adapters/viol-datasets.ts'
        : SALE_SOURCE_IDS.includes(a.id)
        ? 'lib/signals/adapters/sales-datasets.ts'
        : next.has(a.id) && platform
        ? NEXT_PROMOTE_FILE[platform]
        : platform === 'arcgis' && !coverage.has(a.id) ? 'lib/signals/adapters/arcgis-datasets.ts' : platform ? PROMOTE_FILE[platform] : 'its adapter';
      return {
        id: a.id,
        probation: true as const,
        metro: metroOf(a.id),
        lastRunAt: h?.last_run_at ?? null,
        lastSuccessAt: h?.last_success_at ?? null,
        lastError: h?.last_error ?? null,
        check,
        ...(run && isProbationNote(run.error) ? { note: run.error as string } : {}),
        ...(coverage.has(a.id) ? { probe: coverageProbePath(a.id) } : {}),
        promote: VOLUME_ONLY_SOURCES[a.id]
          ? `do not promote: ${VOLUME_ONLY_SOURCES[a.id]}`
          : PAGE_WATCH_IDS.has(a.id)
          ? `remove probation: true and schemaUnverified: true from its entry in ${file}, move its label from lib/signals/proposed-labels.ts to lib/signals/lead-rules.ts SOURCE_DEFAULTS (or a due-date rule), then deploy; members see it only while HOLLER_BIDS_ENABLED is on`
          : `remove probation: true${coverage.has(a.id) ? ' and schemaUnverified: true' : ''} from its entry in ${file}${coverage.has(a.id) ? ` and add its SOURCE_DEFAULTS label in lib/signals/lead-rules.ts${viol.has(a.id) ? ' (proposed in lib/signals/proposed-labels.ts)' : ''}` : ''}, then deploy`,
      };
    })
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

/**
 * Review P3-K: the sources the owner monitor may alert on: on now (no missing env key or flag) and NOT on probation. A probation source is
 * judged in the daily health report and GET /api/admin/sources, never by an alert email (several have assumed URLs and will fail first).
 */
export function monitoredSourceIds(adapters: ReadonlyArray<{ id: string; probation?: boolean }>, missingEnvOf: (a: { id: string }) => readonly string[]): Set<string> {
  return new Set(adapters.filter((a) => missingEnvOf(a).length === 0 && !a.probation).map((a) => a.id));
}

// ---- Round 19 integration (step 1): the probation set read by matching, lists and the business lookup ------------------------------

/**
 * Source ids on probation (round 19, Adapter.probation): read from the same dataset configs the adapters are built from, so a source
 * leaves this set the moment its `probation: true` is removed. tests/integration/r19-int-probation.test.ts pins it equal to the registry's
 * probation adapters.
 *
 * The scan already keeps every probation row out of holler_signals (lib/signals/run.ts writes them to holler_source_samples only). This set
 * is the second wall for the readers that would otherwise trust holler_signals (round 19 integration): matching (lib/signals/match.ts),
 * address lists (lib/lists/core.ts) and the business lookup (lib/enrich/business-lookup.ts) refuse a row whose source is listed here, so a
 * probation row that reached holler_signals by any other path (a manual insert, a half-promoted source) still makes no card, list line or
 * paid lookup. It is independent of the contact gate (alert_hold): neither rule reads or relaxes the other.
 */
export const PROBATION_SOURCE_IDS: ReadonlySet<string> = new Set(
  [
    ...SOCRATA_DATASETS, ...ARCGIS_DATASETS, ...CARTO_DATASETS, ...SALES_DATASETS, HOUSTON_PERMITS_DS, ...PAGE_WATCH_DATASETS.filter((d) => d.verified),
    // Round 45: Arlington County VA permits, always on probation.
    ARLINGTONVA_PERMITS_DS,
    // Round 48: the sources that are not Socrata, ArcGIS or sale config entries, always on probation.
    ...LAUNCH_R48_OTHER,
  ].filter((d) => d.probation === true).map((d) => d.id),
);

/** True when the record's source is on probation. Source ids are exact (no case folding). */
export function isProbationSource(source: string | null | undefined): boolean {
  return typeof source === 'string' && PROBATION_SOURCE_IDS.has(source);
}
