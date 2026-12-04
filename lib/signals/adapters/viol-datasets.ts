import type { CategoryRule, SocrataDataset } from './socrata-datasets';
import type { ArcgisDataset } from './arcgis-datasets';
import { NYC_HPD_HEAT_SOURCE } from '@/lib/signals/hpd-orders';
import { NYC_HEAT_LIVE_FLAG, dc311Live, nycHeatLive } from '@/lib/signals/launch-switches';

/**
 * ROUND 20 VIOL: code-violation and building-problem 311 feeds for metros that lacked them (New York HPD and rodent findings, Washington DC
 * 311, Montgomery County MD housing code for the Washington metro). EVERY entry is ON PROBATION (`probation: true`) and schema-unverified
 * (`schemaUnverified: true`), exactly like round 19 coverage (lib/signals/adapters/coverage-datasets.ts): its rows go to holler_source_samples
 * only, never to a member, a card, an email, a push, a public page or a count, until the owner has probed it
 * (/api/admin/coverage-probe?source=<id>), read real samples and promoted it (LAUNCH.md, "Round 20 violations and inspections").
 *
 * Provenance: /home/claude/gates/r20/VIOL-research.md (2026-11-22). NO data row was ever pulled from these portals (the sandbox cannot reach
 * them). Column tags:
 *   [O]  read on the publisher's own page or service (HPD data dictionary, DC layer field list)
 *   [3P] read on a third-party page that documents the data (column names may be stale)
 *   [A]  assumed (API spelling of a documented column, a value vocabulary, a volume)
 * Socrata: a schema-unverified dataset asks ONLY for the columns it reads ($select), so a person column the portal has is never downloaded,
 * and a 400 for an unknown column is reported as "schema mismatch". ArcGIS: the layer's field list is read first and only configured columns
 * that exist are asked for (outFields).
 *
 * PRIVACY. Never named here, so never fetched: Phoenix NSD owner, complainant and inspector columns (whatever their names); HPD Apartment and Story (they locate a unit), owner and registration contacts (other datasets);
 * DC 311 INSPECTORNAME (staff) and DETAILS (resident free text); Montgomery unit_number and location_description (free text). No entry carries a
 * contact spec (violations and 311 rows never get contacts). Addresses are block level (socrata.ts publicAddress / blockAddress) after the
 * shared site-address rule (strictAddress, lib/contacts cleanAddress); 311 summaries carry no address at all. HPD order texts are read for
 * trades only and never printed (freeTextFields): the card title uses fixed words for its trades (permit-privacy.ts civicLabel).
 *
 * INSPECTIONS. The shared inspection path is the FOOD path ("Failed inspection in <city>: food establishment"; migration 0007 rewrites every
 * source whose id ends in "-inspections" to that title). A DOHMH rodent inspection that finds active rat signs is an order to the owner at a
 * named address, so it is modelled as a violation, and its id deliberately does NOT end in "-inspections".
 */

const D = (domain: string, id: string) => `https://${domain}/api/views/${id}.json`;
const M = (layerUrl: string) => `${layerUrl}?f=json`;
const NYC = 'data.cityofnewyork.us';
const MONTGOMERY = 'data.montgomerycountymd.gov';
export const PHOENIX_NSD_LAYER = 'https://maps.phoenix.gov/pub/rest/services/Public/NSD_Property_Maintenance/MapServer/0';
export const DC_311_LAYER = 'https://maps2.dcgis.dc.gov/DCGIS/rest/services/DCGIS_DATA/ServiceRequests/MapServer/13';
const CHECKED = '2026-11-22';

/**
 * Server-side narrowing of the DC 311 layer to request types that can name a trade (the same keywords the Socrata 311 feeds use,
 * socrata-datasets.ts CIVIC_TYPE_KEYWORDS, re-checked client side by CIVIC_RULES). Literal ArcGIS SQL, no user input.
 */
export const DC_311_TYPE_WHERE = [
  // Review P3-8: no 'RAT' (it matches ADMINISTRATION, REGISTRATION) and no 'TREE' (it matches STREET); rodent types say RODENT.
  'RODENT', 'PEST', 'GRAFFITI', 'DUMP', 'JUNK', 'DEBRIS', 'HEAT', 'SEWER', 'MOLD', 'BULK', 'HOUSING', 'BLDG', 'WEED', 'GRASS', 'VACANT',
]
  .map((k) => `UPPER(SERVICECODEDESCRIPTION) LIKE '%${k}%'`)
  .join(' OR ');

/**
 * Review P3-2: HPD order wording the shared violation rules do not read. HPD only (SocrataDataset.extraRules), so no live source changes.
 * Order texts these were written from (HPD form [A]): "§ 27-2031 ADM CODE PROVIDE HOT WATER AT ALL HOT WATER FIXTURES", "REPAIR THE BROKEN
 * OR DEFECTIVE RADIATOR", "ABATE THE NUISANCE CONSISTING OF STOPPAGE IN THE TOILET", "PROVIDE AN APPROVED AND OPERATIONAL CARBON MONOXIDE
 * DETECTING DEVICE". Elevator orders are deliberately NOT mapped: no Holler trade does elevator work (it needs a licensed elevator
 * contractor), so such a row names no trade and is dropped.
 */
export const HPD_EXTRA_RULES: CategoryRule[] = [
  { re: /\bhot water\b/i, add: ['plumbing'] },
  { re: /\bradiators?\b/i, add: ['hvac'] },
  { re: /\b(?:stoppage|clogged|stopped up)\b/i, add: ['plumbing'] },
  { re: /carbon monoxide|\bco detect/i, add: ['electrical'] },
];

/** Review P3-3: Montgomery reads its condition "Inoperable" only with a vehicle item (a towing or hauling job); otherwise the item alone. */
export function montgomeryText(get: (field: string) => string): string {
  const item = get('item');
  const condition = get('condition');
  const vehicle = /\b(?:vehicle|car|auto|truck|trailer|boat|motorcycle|rv)\b/i.test(item);
  const keep = /\binoperable\b/i.test(condition) && !vehicle ? condition.replace(/\binoperable\b/gi, '').trim() : condition;
  return [item, keep].filter(Boolean).join(' | ');
}

/**
 * Round 45: Montgomery's uncorrected-violation rule, in SoQL, for the scan's clock: no corrected date, or a corrected date after today (a
 * correct-by date, if the county ever writes one; no such row has been seen). The first half is exactly the old `corrected IS NULL`.
 * DIAGNOSTIC, not a fix: since the 2026-12-01 remap every run returned no row although the newest inspection (2026-11-24) is inside the 30
 * day window, so every row of the window has a corrected date in the past. Those rows are not actionable and stay out; the feed is expected
 * to stay at 0 rows until the county publishes uncorrected violations. windowCountWhy makes a quiet run say so (one count of the window).
 */
export function montgomeryUncorrectedWhere(now: Date): string {
  // The county's calendar day, from its parts (never from a locale's date layout).
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (t: 'year' | 'month' | 'day') => parts.find((p) => p.type === t)?.value ?? '';
  const day = `${part('year')}-${part('month')}-${part('day')}`;
  return `corrected IS NULL OR corrected > '${day}T23:59:59'`;
}

/**
 * Round 45 (HOLLER_NYC_HEAT_LIVE): server-side narrowing of the HPD dataset to heat and hot water orders (Adm. Code 27-2028 to 27-2031 by
 * section number, or by the order's own words). The adapter re-reads every row (hpd-orders.ts hpdCodeOf) and keeps only codes 'heat' and
 * 'hot-water' (hpdHeatOnly), so a heating-access order (27-2033) or a water-heater repair the words also match is dropped. Literal SoQL.
 */
export const HPD_HEAT_WHERE = [
  "violationstatus = 'Open'",
  "class IN ('B','C')",
  `(${['27-2028', '27-2029', '27-2030', '27-2031'].map((n) => `novdescription like '%${n}%'`).concat(
    ['PROVIDE HEAT', 'ADEQUATE HEAT', 'SUFFICIENT HEAT', 'SUPPLY OF HEAT', 'HOT WATER'].map((w) => `upper(novdescription) like '%${w}%'`),
  ).join(' OR ')})`,
].join(' AND ');

export const VIOL_SOCRATA_DATASETS: SocrataDataset[] = [
  // ---- New York --------------------------------------------------------------------------------------------------------------------
  {
    id: 'socrata-nyc-hpd-violations', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYC, datasetId: 'wvxf-dwi5',
    kind: 'civic', subtype: 'violation', idField: 'violationid', dateField: 'novissueddate', latField: 'latitude', lonField: 'longitude',
    titleFields: ['novdescription'], textFields: ['novdescription'], freeTextFields: ['novdescription'], summaryFields: ['currentstatus'], extraRules: HPD_EXTRA_RULES, hpdOrders: true, keepFields: ['class'],
    addressFields: ['housenumber', 'streetname'], zipField: 'zip', strictAddress: true, addressRule: 'nyc',
    extraWhere: "violationstatus = 'Open' AND class IN ('B','C')",
    // Round 46: the quiet-run read of the newest date sorted the whole dataset (millions of rows) and never answered inside 4 s, so every
    // quiet run said "the newest record in the dataset could not be read". It now sorts the last 30 days only. Why runs are quiet at all:
    // novissueddate is a day (midnight New York) and HPD loads a day's orders the next afternoon, so from about 04:00 New York the 48 hour
    // window holds no loaded day until the next load (samples 2026-12-01 to 12-03: every stored day was read by the 21:15 UTC run). The
    // window is not widened: one loaded day already fills the 6 page cap.
    newestProbeDays: 30,
    lookbackOverride: 2, maxPages: 6, windowForwardDays: 0, cadenceMinutes: 360, verified: true, probation: true, schemaUnverified: true,
    verifiedUrl: D(NYC, 'wvxf-dwi5'), fieldSource: 'assumed',
    note: 'ON PROBATION (round 20 VIOL). HPD Housing Maintenance Code Violations, "updated daily", last modified 2026-11-17 [O]. Columns from HPD\'s own data dictionary [O]; their SODA spelling (lower case, no spaces) and latitude/longitude are [A]. Classes B (hazardous) and C (immediately hazardous) only: class A includes paperwork orders ("FILE ANNUAL BEDBUG REPORT") and I is informational. NOVDescription is the order number\'s fixed text plus a location tail ("AT NORTH WALL IN THE BATHROOM LOCATED AT APT 2A"): classified, never printed. Apartment and Story are never requested. About 7,000 B and C violations a week [A]: 2 day window, 6 pages; a full last page is reported as "row cap reached".',
  },
  {
    // Round 45: HPD heat and hot water orders as a LIVE source behind HOLLER_NYC_HEAT_LIVE (default off: probation, never fetched).
    id: NYC_HPD_HEAT_SOURCE, city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYC, datasetId: 'wvxf-dwi5',
    label: 'New York City open data: HPD heat and hot water orders',
    kind: 'civic', subtype: 'violation', idField: 'violationid', dateField: 'novissueddate', latField: 'latitude', lonField: 'longitude',
    titleFields: ['novdescription'], textFields: ['novdescription'], freeTextFields: ['novdescription'], summaryFields: ['currentstatus'], extraRules: HPD_EXTRA_RULES,
    hpdOrders: true, hpdHeatOnly: true, keepFields: ['class'],
    addressFields: ['housenumber', 'streetname'], zipField: 'zip', strictAddress: true, addressRule: 'nyc',
    extraWhere: HPD_HEAT_WHERE,
    lookbackOverride: 3, maxPages: 2, windowForwardDays: 0, cadenceMinutes: 360, verified: true, probation: !nycHeatLive(), selectOnly: true, flag: NYC_HEAT_LIVE_FLAG,
    verifiedUrl: D(NYC, 'wvxf-dwi5'), fieldSource: 'sourced',
    note: 'Round 45, behind HOLLER_NYC_HEAT_LIVE (off: on probation and never fetched; on: LIVE, read when the configs load, so set it before a deploy). The HPD dataset of socrata-nyc-hpd-violations (which stays on probation), narrowed to open class B and C heat and hot water orders (HPD_HEAT_WHERE). Every column read here is one socrata-nyc-hpd-violations has returned in production since 2026-11-24 (1,500 samples, data.hpd present since 2026-11-30). Each row is kept only when its order is a heat or hot water order (hpdHeatOnly) and tagged with ONE trade: heat hvac, hot water plumbing. Labels: lead-rules.ts nyc-hpd-per-building (the first heat or hot water order at a building in a heating season is a heads-up, any other is feed only). Location: the block (New York rule), never a house number, an apartment or a story (Apartment and Story are never requested; the order text, which can name an apartment, is classified and never printed). selectOnly keeps the column allow-list.',
  },
  {
    id: 'socrata-nyc-rodent-violations', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYC, datasetId: 'p937-wjvj',
    // 2026-12-01: column names read from the live column list (api/views/p937-wjvj.json). The id column is job_id ("JOB ID / CASE ID"); one
    // job can hold several inspections (Initial, then Compliance), so the external id is job_id plus inspection_date.
    kind: 'civic', subtype: 'violation', idField: 'job_id', idFields: ['job_id', 'inspection_date'], dateField: 'inspection_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['result'], textFields: ['result'], summaryFields: ['inspection_type'],
    addressFields: ['house_number', 'street_name'], zipField: 'zip_code', strictAddress: true, addressRule: 'nyc',
    extraWhere: "upper(result) like '%RAT%'",
    lookbackOverride: 7, maxPages: 2, windowForwardDays: 0, cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true,
    verifiedUrl: D(NYC, 'p937-wjvj'), fieldSource: 'sourced',
    note: 'ON PROBATION (round 20 VIOL; columns repaired 2026-12-01). DOHMH "Rodent Inspection", rowsUpdatedAt 2026-11-24 [O]. EVERY column read here was checked on 2026-12-01 against the live column list (api/views/p937-wjvj.json, 29 columns) [O]: job_id (was the guessed job_ticket_or_work_order_id, which the portal refused), inspection_date (calendar_date), inspection_type, result, house_number, street_name, zip_code, latitude, longitude. The dataset has no owner or person-name column [O]; observations, letter_type, bbl, bin, block and lot are never requested. Live result vocabulary since 2026-10-01 [O]: Passed 16,403; Failed for Rat Activity 4,648; Failed for Rat Activity and Other Reason 1,912; Failed for Other Reason 2,042; Bait applied 3,776; Stoppage done 399; Monitoring visit 214; Cleanup done 17. The rat filter keeps only the two "Failed for Rat Activity" values (about 6,560 in 8.5 weeks, roughly 770 a week: 2 pages of 500 cover the 7 day window). An active-rat finding is an order to the owner of a named property, so it is a VIOLATION record (the "-inspections" food path and migration 0007 would title it "food establishment"). schemaUnverified stays true on purpose: it keeps the $select allow-list, the 8 s request timeout and the paging budget a probation run needs.',
  },
  // ---- Washington DC metro (Montgomery County, MD) ----------------------------------------------------------------------------------
  {
    id: 'socrata-montgomery-violations', city: 'Montgomery County', state: 'MD', countyAnchor: { lat: 39.084, lon: -77.1528 }, tz: 'America/New_York',
    domain: MONTGOMERY, datasetId: 'k9nj-z35d',
    // 2026-12-01: column names read from the live column list (api/views/k9nj-z35d.json). The third-party camel-case names were wrong:
    // dateInspected is inspection_date, dateCorrected is corrected, and there is no violation category column.
    kind: 'civic', subtype: 'violation', idField: 'violation_id', dateField: 'inspection_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['item', 'condition'], textFields: ['item', 'condition'], textOf: montgomeryText, summaryFields: ['condition'],
    addressFields: ['street_address'], zipField: 'zip_code', strictAddress: true,
    // Round 45: diagnostic. `corrected IS NULL` returned no row since the 2026-12-01 remap while the newest inspection_date (2026-11-24) was
    // inside the 30 day window: every row there has a corrected date. Same filter (plus a future correct-by date), and a quiet run now
    // counts the window once and says so. Expected to stay at 0 rows until the county publishes uncorrected violations.
    extraWhereAt: montgomeryUncorrectedWhere, windowCountWhy: 'every one has a corrected date (already corrected)',
    // Round 46 decision: corrected violations stay out. A corrected row is work already done (or a "No Violations Observed" visit closed the
    // same day), so it is no opening for any trade, and as background it would only say a fixed problem once existed. The source makes no
    // coverage claim (probation: no feed list, /check, map or count names it). It keeps running (2 cheap reads a day) so the first
    // uncorrected violation the county publishes is stored; its quiet reason is recorded in lib/signals/retired-sources.ts KNOWN_QUIET_SOURCES.
    lookbackOverride: 30, maxPages: 2, windowForwardDays: 0, cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true,
    verifiedUrl: D(MONTGOMERY, 'k9nj-z35d'), fieldSource: 'sourced',
    note: 'ON PROBATION (round 20 VIOL; columns repaired 2026-12-01). Montgomery County MD "Housing Code Violations", rowsUpdatedAt 2026-11-15 [O]. EVERY column read here was checked on 2026-12-01 against the live column list (api/views/k9nj-z35d.json, 32 columns) [O]: violation_id (number), inspection_date (calendar_date; was the guessed date_inspected, which the portal refused), corrected (calendar_date; the old date_corrected does not exist), item, condition, street_address, zip_code, latitude, longitude. There is no violation_category column (dropped from the summary). unit_number and location_description are never requested; the dataset has no owner or person-name column [O]. A violation appears once per linked service request (same violation_id): duplicates collapse on the external id. Some rows carry latitude/longitude "0": those are read as no coordinates (the county anchor places them). Uncorrected violations only (round 45: montgomeryUncorrectedWhere; every row of the 30 day window has had a corrected date since 2026-12-01, so 0 rows are expected until the county publishes uncorrected ones, and a quiet run says how many rows the window holds): a "No Violations Observed" visit is marked corrected the same day. 30 day window: the county portal lags about two weeks (socrata-montgomery-permits). schemaUnverified stays true on purpose: it keeps the $select allow-list, the 8 s request timeout and the paging budget a probation run needs.',
  },
];

export const VIOL_ARCGIS_DATASETS: ArcgisDataset[] = [
  // ---- Phoenix (scorecard priority: a code-enforcement feed with a street address in a metro that has none) ------------------------
  {
    id: 'arcgis-phoenix-violations', city: 'Phoenix', state: 'AZ', tz: 'America/Phoenix', layerUrl: PHOENIX_NSD_LAYER,
    kind: 'civic', subtype: 'violation', idField: 'CASE_NUMBER', dateField: 'OPEN_DATE', dateType: 'date',
    titleFields: ['CASE_TYPE'], textFields: ['CASE_TYPE', 'VIOLATION_TYPE', 'VIOLATION_DESC'], summaryFields: ['CASE_TYPE', 'CASE_STATUS'],
    addressFields: ['ADDRESS'], zipField: 'ZIP', strictAddress: true,
    windowForwardDays: 0, lookbackOverride: 14, cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true,
    verifiedUrl: M(PHOENIX_NSD_LAYER), checkedOn: CHECKED, fieldSource: 'assumed',
    // Round 46: RETIRED while HOLLER_RETIRED_FEEDS_ENABLED is on (lib/signals/retired-sources.ts). The layer's real fields, read by the scan
    // on 2026-12-04: CSM_CASENO, CSM_ADDRESS, CSM_STATUS, ESRI_OID, NOTES, PRC_COUN_DIST, TOTAL_INSP. No date column, so no window and no
    // record date: a remap to CSM_CASENO would read every open case as new on every run. NOTES (staff free text) must never be read.
    note: 'ON PROBATION (round 20 VIOL, scorecard priority). City of Phoenix Neighborhood Services "NSD Property Maintenance", MapServer layer 0: "complaints made on properties in the City of Phoenix", subject to the phoenixopendata.com Terms of Use [O: item info]. The layer\'s FIELD LIST WAS NOT READABLE here: EVERY column name is [A] (CASE_NUMBER, OPEN_DATE, CASE_TYPE, VIOLATION_TYPE, VIOLATION_DESC, CASE_STATUS, ADDRESS, ZIP). The adapter reads the layer\'s own field list first: a missing id or date column is "schema mismatch: expected CASE_NUMBER, OPEN_DATE" with no data query, and the probe lists the real column names, so one probe gives the fix. Owner, complainant and inspector columns are never named. The same cases are published as a CSV on phoenixopendata.com ("Property Maintenance Data") [O]. Freshness and volume not known [A]: 14 day window.',
  },
  {
    id: 'arcgis-dc-311', city: 'Washington', state: 'DC', tz: 'America/New_York', layerUrl: DC_311_LAYER,
    kind: 'civic', subtype: '311', idField: 'SERVICEREQUESTID', dateField: 'ADDDATE', dateType: 'date', latField: 'LATITUDE', lonField: 'LONGITUDE',
    titleFields: ['SERVICECODEDESCRIPTION'], textFields: ['SERVICECODEDESCRIPTION', 'SERVICETYPECODEDESCRIPTION'],
    summaryFields: ['SERVICECODEDESCRIPTION', 'SERVICEORDERSTATUS'], zipField: 'ZIPCODE',
    extraWhere: DC_311_TYPE_WHERE,
    // Round 45: HOLLER_DC_311_LIVE takes it off probation (read when the configs load). Its labels: lead-rules.ts SOURCE_DEFAULTS context
    // and rule dc-311-city-work; only a request on PRIVATE property (soon-private-property-311, act-private-graffiti) reaches a member.
    // While every DC 311 type it reads is city work (0 cards for any trade, measured 2026-12-03), it is never claimed as coverage either:
    // HOLLER_DC_311_LIVE adds no "311" to the DC city feeds, titles, /check or the coverage map. Remove this when a type reaches members.
    lookbackOverride: 2, windowForwardDays: 0, cadenceMinutes: 180, verified: true, probation: !dc311Live(), schemaUnverified: true, coverageClaim: false,
    verifiedUrl: M(DC_311_LAYER), checkedOn: CHECKED, fieldSource: 'assumed',
    note: 'ON PROBATION (round 20 VIOL). DC 311 "All Service Requests - Last 90 Days", MapServer layer 13 (a rolling layer: no yearly swap). Field names [O] from the 2026 layer (21) of the same service; that layer 13 has the same names is [A] (the service says it matches the current fiscal year layer). INSPECTORNAME (staff) and DETAILS (resident free text) are never requested. Request types were not read [A]: most are city work (rodent baiting, bulk pickup, dumping), which the current 311 rules leave as context; only types that name a building problem reach a member. 311 summaries carry no address.',
  },
];
