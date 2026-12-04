import type { CategoryRule, SocrataDataset } from './socrata-datasets';
import { R48_FLAGS } from '@/lib/signals/r48-switches';

/**
 * ROUND 48: New York launch-market feeds on Socrata. EVERY entry is ON PROBATION (`probation: true`, rows go to holler_source_samples only)
 * and schema-unverified (`schemaUnverified: true`): it asks ONLY for the columns named here ($select), and a portal that refuses a column
 * answers HTTP 400, which the adapter turns into "schema mismatch: ..." with the dataset's real column names (socrata.ts socrataRefusedLine),
 * so the first run tells the owner the fix. Each sits behind its own default-off switch (lib/signals/r48-switches.ts).
 *
 * Provenance. This unit's shell cannot reach data.cityofnewyork.us or data.ny.gov, and WebFetch was not allowed, so NO row and NO column list
 * was read. Tags:
 *   [O]  the dataset's title and id, seen on the catalog listing (catalog.data.gov search results, 2026-12-04)
 *   [A]  assumed: the column names (the API spelling of each dataset's documented fields, from memory of the DOB NOW and SLA exports) and
 *        every value vocabulary. The round 20 research (gates/r20/VIOL-research.md 1c) left these DOB NOW sets out for paperwork penalties
 *        and person-name columns; the owner asked for them on Dec 4. The answer here: only engineering findings (unsafe or SWARMP facade,
 *        a boiler or elevator inspection with defects) are kept, never a penalty or a late filing, and no person column is ever named.
 *
 * PRIVACY. Never named, so never fetched: the facade QEWI (an engineer, a person) and owner columns, the boiler applicant and owner first and
 * last names, the elevator owner and inspector columns, the SLA principal. Violations carry no contact; the address is the BLOCK (NYC rule,
 * nyc-address.ts nycBlockAddress). The SLA licence keeps a business name only, through the licence name rule (a bare personal name fails),
 * and only in the private contacts table; it prints no street address and stores no site.
 */

const NYC = 'data.cityofnewyork.us';
const NYS = 'data.ny.gov';
const D = (domain: string, id: string) => `https://${domain}/api/views/${id}.json`;
const NYC_CENTER = { lat: 40.7128, lon: -74.006 };

/** Borough centres (the same points lib/signals/adapters/sales.ts uses), by the names and codes a DOB or SLA column can hold [A]. */
const MANHATTAN = { lat: 40.7831, lon: -73.9712 };
const BRONX = { lat: 40.8448, lon: -73.8648 };
const BROOKLYN = { lat: 40.6782, lon: -73.9442 };
const QUEENS = { lat: 40.7282, lon: -73.7949 };
const STATEN_ISLAND = { lat: 40.5795, lon: -74.1502 };
export const NYC_BOROUGH_CENTERS: Readonly<Record<string, { lat: number; lon: number }>> = {
  MANHATTAN, 'NEW YORK': MANHATTAN, MN: MANHATTAN, '1': MANHATTAN,
  BRONX, 'THE BRONX': BRONX, BX: BRONX, '2': BRONX,
  BROOKLYN, KINGS: BROOKLYN, BK: BROOKLYN, '3': BROOKLYN,
  QUEENS, QN: QUEENS, '4': QUEENS,
  'STATEN ISLAND': STATEN_ISLAND, RICHMOND: STATEN_ISLAND, SI: STATEN_ISLAND, '5': STATEN_ISLAND,
};

/**
 * Classifier tokens (`other`: a readable row the source does not keep; it counts as the expected shape and is then dropped by
 * fixedTitleText, so a changed value vocabulary reads as "dropped by the keep rule", never as a schema mismatch): fixed words no shared rule reads (socrata-datasets.ts VIOLATION_RULES and BUSINESS_RULES), so each source's trades are
 * exactly the ones its extra rule adds. Exported for tests.
 */
export const R48_TOKENS = { facadeUnsafe: 'dobnowfcdu', facadeSwarmp: 'dobnowfcds', boilerDefect: 'dobnowblrd', elevatorDefect: 'dobnowelvd', other: 'dobnowkeep0' } as const;

/** Facade trades (owner brief): masonry and general contractor, siding and gutters, painting, restoration; pressure washing through its composite (cleaning + siding). */
export const FACADE_TRADES = ['general-contractor', 'siding-gutters', 'painting', 'restoration'] as const;
export const BOILER_TRADES = ['hvac', 'plumbing'] as const;
export const ELEVATOR_TRADES = ['electrical', 'general-contractor'] as const;

const up = (v: string) => v.trim().toUpperCase();

/** The facade filing status, as one of the two kept classes, or null (safe, no report, anything else) [A: "UNSAFE", "SWARMP"]. */
export function facadeClass(status: string): 'unsafe' | 'swarmp' | null {
  const v = up(status);
  if (!v) return null;
  if (/\bSWARMP\b|REPAIR AND MAINTENANCE/.test(v)) return 'swarmp';
  if (/\bUNSAFE\b/.test(v)) return 'unsafe';
  return null;
}

/** A defects column ("Yes", "Y", "TRUE", "1") [A]. */
export const saysYes = (v: string) => /^(?:Y|YES|TRUE|T|1)$/.test(up(v));
/** A failed inspection result or report status [A]. */
export const saysFailed = (v: string) => /\bFAIL(?:ED|URE)?\b|\bDEFECT/.test(up(v));

const FACADE_RULES: CategoryRule[] = [
  { re: new RegExp(`\\b${R48_TOKENS.facadeUnsafe}\\b`), add: [...FACADE_TRADES], severity: 2 },
  { re: new RegExp(`\\b${R48_TOKENS.facadeSwarmp}\\b`), add: [...FACADE_TRADES] },
];
const BOILER_RULES: CategoryRule[] = [{ re: new RegExp(`\\b${R48_TOKENS.boilerDefect}\\b`), add: [...BOILER_TRADES] }];
const ELEVATOR_RULES: CategoryRule[] = [{ re: new RegExp(`\\b${R48_TOKENS.elevatorDefect}\\b`), add: [...ELEVATOR_TRADES] }];

/** Fixed title words (lib/signals/title-i18n.ts FIXED_KEYS has each in Spanish). */
export const R48_FIXED_TITLES = {
  facadeUnsafe: 'unsafe',
  facadeSwarmp: 'repairs needed',
  boilerDefect: 'defects found',
  elevatorDefect: 'defects found',
  slaPending: 'on-premises liquor license pending',
} as const;

/**
 * Review: a facade, boiler or elevator filing is an INSPECTION report, not a code violation. Its title says so ("Façade inspection in New York
 * City: repairs needed"); title-i18n.ts says each in Spanish.
 */
export const INSPECTION_NOUN = { facade: 'Façade', boiler: 'Boiler', elevator: 'Elevator' } as const;
export const inspectionTitle = (noun: (typeof INSPECTION_NOUN)[keyof typeof INSPECTION_NOUN]) => (fixed: string, city: string) => `${noun} inspection in ${city}: ${fixed}`;

/**
 * Review P2: VOLUME COUNT ONLY, never to be promoted. The boiler rows have no street address and sit at their borough's centre, which gives
 * a member nothing to act on and matches the wrong members at borough edges. They stay on probation to measure volume until each row's BIN
 * is joined to a real point (NYC Building Footprints, or DOB job filings for the house number and street, then nycBlockAddress).
 * tests/signals/launch-r48.test.ts fails if such a source leaves probation or gets a SOURCE_DEFAULTS label; the owner overview's promote
 * line says "do not promote".
 */
export const VOLUME_ONLY_SOURCES: Readonly<Record<string, string>> = {
  'socrata-nyc-boiler-defects': 'volume count only: rows sit at the borough centre (no address); join the BIN to a real point before any promotion',
};

export const NYC_FACADES: SocrataDataset = {
  id: 'socrata-nyc-facade-filings', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYC, datasetId: 'xubg-57si',
  kind: 'civic', subtype: 'violation', idField: 'tr6_no', dateField: 'submitted_on',
  titleFields: [], textFields: ['filing_status'], summaryFields: [], addressFields: ['house_no', 'street_name'], addressRule: 'nyc',
  placeByField: { field: 'borough', places: NYC_BOROUGH_CENTERS },
  textOf: (get) => {
    const c = facadeClass(get('filing_status'));
    return c === 'unsafe' ? R48_TOKENS.facadeUnsafe : c === 'swarmp' ? R48_TOKENS.facadeSwarmp : R48_TOKENS.other;
  },
  fixedTitleText: (get) => {
    const c = facadeClass(get('filing_status'));
    return c === 'unsafe' ? R48_FIXED_TITLES.facadeUnsafe : c === 'swarmp' ? R48_FIXED_TITLES.facadeSwarmp : null;
  },
  titleOf: inspectionTitle(INSPECTION_NOUN.facade),
  extraRules: FACADE_RULES,
  extraWhere: "upper(filing_status) like '%UNSAFE%' OR upper(filing_status) like '%SWARMP%'",
  lookbackOverride: 30, windowForwardDays: 0, cadenceMinutes: 720,
  verified: true, probation: true, schemaUnverified: true, flag: R48_FLAGS.nycFacades,
  verifiedUrl: D(NYC, 'xubg-57si'), fieldSource: 'assumed',
  label: 'New York City open data: facade inspection filings',
  note: 'ON PROBATION, off unless HOLLER_NYC_FACADES_ENABLED. DOB NOW: Safety, Facades Compliance Filings (xubg-57si) [O title and id]. Columns [A]: tr6_no (filing id), submitted_on (date), filing_status (SAFE, SWARMP, UNSAFE, NO REPORT FILED), house_no, street_name, borough. Only UNSAFE and SWARMP filings are asked for (SoQL) and kept (facadeClass). A facade filing covers the whole building: block-level address only. qewi_* (the engineer), owner and penalty columns are never named.',
};

export const NYC_BOILERS: SocrataDataset = {
  id: 'socrata-nyc-boiler-defects', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYC, datasetId: '52dp-yji6',
  kind: 'civic', subtype: 'violation', idField: 'tracking_number', dateField: 'inspection_date',
  titleFields: [], textFields: ['defects_exist', 'report_status'], summaryFields: [],
  // Rows carry a BIN and no street address [A, VIOL-research 1c]: the BIN's first digit is the borough (1 Manhattan ... 5 Staten Island).
  placeByField: { field: 'bin_number', places: NYC_BOROUGH_CENTERS, chars: 1 },
  textOf: (get) => (saysYes(get('defects_exist')) || saysFailed(get('report_status')) ? R48_TOKENS.boilerDefect : R48_TOKENS.other),
  fixedTitleText: (get) => (saysYes(get('defects_exist')) || saysFailed(get('report_status')) ? R48_FIXED_TITLES.boilerDefect : null),
  titleOf: inspectionTitle(INSPECTION_NOUN.boiler),
  extraRules: BOILER_RULES,
  extraWhere: "upper(defects_exist) like 'Y%' OR upper(report_status) like '%FAIL%'",
  lookbackOverride: 30, windowForwardDays: 0, cadenceMinutes: 720,
  verified: true, probation: true, schemaUnverified: true, flag: R48_FLAGS.nycBoilers,
  verifiedUrl: D(NYC, '52dp-yji6'), fieldSource: 'assumed',
  label: 'New York City open data: boiler inspections',
  note: 'ON PROBATION FOR GOOD (VOLUME_ONLY_SOURCES: never promote while rows sit at the borough centre), off unless HOLLER_NYC_BOILERS_ENABLED. DOB NOW: Safety Boiler. The dataset id 52dp-yji6 is [A] (catalog.data.gov "dob-now-safety-boiler" is the listing [O]; its id could not be read here): a wrong id answers 404 and the run says so. Columns [A]: tracking_number, inspection_date, defects_exist (Yes/No), report_status, bin_number. Kept: defects found or a failed report. The applicant and owner first and last name columns are never named. No street address on these rows: placed at the borough centre from the BIN (approximate), no address printed.',
};

export const NYC_ELEVATORS: SocrataDataset = {
  id: 'socrata-nyc-elevator-defects', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYC, datasetId: 'e5aq-a4j2',
  kind: 'civic', subtype: 'violation', idField: 'device_number', idFields: ['device_number', 'inspection_date'], dateField: 'inspection_date',
  titleFields: [], textFields: ['defects_exist'], summaryFields: [], addressFields: ['house_number', 'street_name'], addressRule: 'nyc',
  placeByField: { field: 'borough', places: NYC_BOROUGH_CENTERS },
  textOf: (get) => (saysYes(get('defects_exist')) ? R48_TOKENS.elevatorDefect : R48_TOKENS.other),
  fixedTitleText: (get) => (saysYes(get('defects_exist')) ? R48_FIXED_TITLES.elevatorDefect : null),
  titleOf: inspectionTitle(INSPECTION_NOUN.elevator),
  extraRules: ELEVATOR_RULES,
  extraWhere: "upper(defects_exist) like 'Y%'",
  lookbackOverride: 30, windowForwardDays: 0, cadenceMinutes: 720,
  verified: true, probation: true, schemaUnverified: true, flag: R48_FLAGS.nycElevators,
  verifiedUrl: D(NYC, 'e5aq-a4j2'), fieldSource: 'assumed',
  label: 'New York City open data: elevator inspections',
  note: 'ON PROBATION, off unless HOLLER_NYC_ELEVATORS_ENABLED. DOB NOW Elevator Safety Compliance (e5aq-a4j2) [O title and id]. Columns [A]: device_number, inspection_date, defects_exist, house_number, street_name, borough. Defects only; small volume. The id is device plus inspection day. Owner and inspector columns are never named.',
};

/** On-premises licence types (bars, restaurants, taverns, clubs, hotels, caterers) [A: SLA licence type names]. */
export const SLA_ON_PREMISES_RE = /\bON[- ]?PREMISES?\b|\bRESTAURANT|\bTAVERN|\bEATING PLACE|\bCLUB\b|\bHOTEL|\bCATER|\bBAR\b|\bCABARET/;
/** Licence types that are not a new place to eat or drink (stores, makers, wholesalers, permits) [A]. */
export const SLA_NOT_ON_PREMISES_RE = /\bOFF[- ]?PREMISES?\b|GROCERY|DRUG ?STORE|WHOLESALE|WINERY|BREWER|DISTILL|MANUFACTUR|LIQUOR STORE|WINE STORE|FARM|IMPORTER|SOLICITOR|TEMPORARY|\bPERMIT\b/;
export const slaOnPremises = (type: string) => SLA_ON_PREMISES_RE.test(up(type)) && !SLA_NOT_ON_PREMISES_RE.test(up(type));

/** The five boroughs as the SLA county column names them [A]. */
export const SLA_NYC_COUNTIES = ['NEW YORK', 'KINGS', 'QUEENS', 'BRONX', 'RICHMOND'] as const;

export const NYS_SLA_PENDING: SocrataDataset = {
  id: 'socrata-nys-sla-pending', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: NYS, datasetId: 'f8i8-k2gm',
  kind: 'civic', subtype: 'business', idField: 'serial_number', dateField: 'received_date',
  titleFields: [], textFields: ['license_type'], summaryFields: ['license_type'], zipField: 'zip',
  zipCentroid: { near: NYC_CENTER, maxMi: 25 },
  placeByField: { field: 'county', places: NYC_BOROUGH_CENTERS },
  keepRow: (get) => SLA_NYC_COUNTIES.includes(up(get('county')) as (typeof SLA_NYC_COUNTIES)[number]) && slaOnPremises(get('license_type')),
  keepFields: ['county', 'license_type'],
  fixedTitleText: () => R48_FIXED_TITLES.slaPending,
  extraWhere: `upper(county) in (${SLA_NYC_COUNTIES.map((c) => `'${c}'`).join(',')})`,
  lookbackOverride: 30, windowForwardDays: 0, cadenceMinutes: 720,
  verified: true, probation: true, schemaUnverified: true, selectOnly: true, flag: R48_FLAGS.nysSlaPending,
  verifiedUrl: D(NYS, 'f8i8-k2gm'), fieldSource: 'assumed',
  label: 'New York State open data: pending liquor license applications',
  contacts: {
    verifiedUrl: D(NYS, 'f8i8-k2gm'), checkedOn: '2026-12-04', fieldStatus: 'assumed', assumedFields: ['dba', 'premises_name'],
    // Review delta 2 (commander decision: privacy over coverage): the STRICT licence name rule only (lib/contacts/trade-name.ts
    // cleanBusinessName). The DBA when it passes; else the premises (licensee) name when IT passes; else no name. The licensee is compared
    // as the row's other name, so a DBA sharing a word with a person licensee gives nothing. Many licences carry no name: by design.
    // No site, no principal.
    orgs: [{ role: 'business', nameFields: ['dba', 'premises_name'], ownerNameFields: ['premises_name'] }],
  },
  note: 'ON PROBATION, off unless HOLLER_NYS_SLA_PENDING_ENABLED. NY State Liquor Authority, Current SLA Pending Licenses (f8i8-k2gm) [O title and id]. Columns [A]: serial_number, received_date, county, license_type, dba, premises_name, zip. Kept: the five NYC counties (SoQL and keepRow) and on-premises licence types only (a bar or restaurant about to open). No principal or person column is named; the business name goes only to the private contacts table through the licence name rule. No street address is printed or stored; the row sits at its ZIP centroid, else the borough centre (approximate).',
};

export const R48_SOCRATA_DATASETS: SocrataDataset[] = [NYC_FACADES, NYC_BOILERS, NYC_ELEVATORS, NYS_SLA_PENDING];
