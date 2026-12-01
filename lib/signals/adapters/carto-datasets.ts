import type { ContactSpec } from '@/lib/contacts/extract';
import type { SocrataDataset, SocrataSubtype } from './socrata-datasets';

/**
 * Config for the Carto SQL adapters (Philadelphia, https://phl.carto.com/api/v2/sql). A Carto table is a flat table like a Socrata one, so a
 * dataset here is a thin wrapper: the `parse` part is the SAME shape of config the Socrata parser reads (title fields, text fields, summary
 * fields, address, contacts) and carto.ts feeds the rows to the same parser (parseSocrataReport), so permits, violations and licences are
 * titled, categorised, privacy-filtered and contact-extracted exactly like the Socrata ones.
 *
 * Provenance: table names, column names and sample values come from the other team's live recon of 2026-11-22 (their
 * /home/claude/runlog/recon-phl-nyc.md, SOURCED there; that file is NOT in this repository or on this machine: ported in round 19 UNIFY
 * from origin/r10-integrate 4fad4af and 6d4a179). Anything not in that recon is marked ASSUMED below. This port re-checked nothing live.
 *
 * PRIVACY: `columns` is the whole SELECT list. It never names opa_owner, legalfirstname, legallastname, ownercontact*name, or any other
 * column that holds a person, so those values are never fetched. legalname and business_name are fetched only to feed the organisation
 * check (cleanOrgName) and only survive `prepareRow` for rows whose legalentitytype is Company.
 */

export type CartoSubtype = Extract<SocrataSubtype, 'permit' | 'violation' | 'business' | '311'>;

export interface CartoDataset {
  /** Adapter id and signal `source`. */
  id: string;
  city: string;
  state: string;
  table: string;
  kind: 'permit' | 'civic';
  subtype: CartoSubtype;
  /** Column that uniquely identifies the record. */
  idField: string;
  /** Newest-date column used for the lookback, NOT NULL filter and ORDER BY. */
  dateField: string;
  /** Plain columns to SELECT (the_geom is added as lat/lon through ST_Y/ST_X). */
  columns: string[];
  /** Raw SQL appended with AND (column vocabulary below). */
  extraWhere?: string;
  /** The window never reaches back less than this many days before `now` (publication lag; duplicates are absorbed by unique(source, external_id)). */
  minLookbackDays: number;
  cadenceMinutes: number;
  /** Human-readable page of the dataset (ASSUMED slugs, see the run log). */
  sourceUrl: string;
  /** True while on probation (rows go to holler_source_samples only). Owner read the samples 2026-12-01: permits and violations live, business stays on probation (its newest rows are vacant-property licences, not new businesses; those are now excluded in SQL, see PHL_BUSINESS_EXCLUDED_LICENSE_TYPES, and promotion waits on a fresh sample read). */
  probation: boolean;
  fieldSource: 'sourced' | 'assumed';
  /**
   * Round 41: column names not read from the table itself (fieldSource 'assumed'). The adapter then uses the short request timeout, and a
   * refused column list (HTTP 400) or rows that lack the id or date column become ONE "error: schema mismatch: ..." line naming the
   * table's real columns (read with SELECT * ... LIMIT 0: names only, no row), the same line the Socrata and ArcGIS feeds write.
   */
  schemaUnverified?: boolean;
  /** Round 41: a default-off env switch the source needs (Adapter.enabled / Adapter.flag). Absent: always on. */
  flag?: string;
  note?: string;
  /** Row clean-up applied before the shared parser reads it (private-person fields blanked). Pure. */
  prepareRow?: (row: Record<string, unknown>) => Record<string, unknown>;
  /** The Socrata-shaped parse config. */
  parse: Pick<SocrataDataset, 'titleFields' | 'textFields' | 'summaryFields' | 'addressFields' | 'zipField' | 'freeTextFields' | 'mixedTextFields'> & { contacts?: ContactSpec };
}

/** Where the contact column names were read: the Carto SQL API itself (SELECT * ... LIMIT 3, the other team's recon of 2026-11-22). */
export const PHL_RECON = 'https://phl.carto.com/api/v2/sql';
const CONTACT_CHECKED = '2026-11-22';

/** Business licences: a person's licence (legalentitytype Individual) never yields a name: the name columns are blanked before parsing. */
export function phlBusinessPrepare(row: Record<string, unknown>): Record<string, unknown> {
  const t = typeof row.legalentitytype === 'string' ? row.legalentitytype.trim().toLowerCase() : '';
  if (t === 'company') return row;
  return { ...row, legalname: '', business_name: '' };
}

/**
 * Licence types kept OUT of the business dataset: they license a property, a vehicle, an event or a fixture, not a new local business.
 * 'Rental' and 'Limited Lodging Operator' are SOURCED (recon, business_licenses rows 1 to 3, licensetype).
 * The rest are SOURCED from the probation samples (holler_source_samples, carto-phl-business, newest 300 read 2026-12-01: 166 rows,
 * 81 of them 'Vacant Residential Property / Lot'): vacant property / lot licences (landlord duty, not a business), High Rise (a building
 * licence), Dumpster License - Private Property, Tow Truck (one per vehicle; 'Tow Company' is the business and is kept), Annual Small
 * Games Of Chance (raffle licence of a club or charity) and Streetery License (outdoor seating of an existing restaurant).
 * 'Vacant Commercial Property / Lot' is ASSUMED (the residential twin of a sourced type; not yet seen in samples).
 * Add values here, nothing else changes.
 */
export const PHL_BUSINESS_EXCLUDED_LICENSE_TYPES: readonly string[] = [
  'Rental',
  'Limited Lodging Operator',
  'Vacant Residential Property / Lot',
  'Vacant Commercial Property / Lot',
  'High Rise',
  'Dumpster License - Private Property',
  'Tow Truck',
  'Annual Small Games Of Chance',
  'Streetery License',
];

/** SQL for the exclusion: a null licensetype is kept, an excluded one is not. Values are single-quote escaped. */
export function phlBusinessTypeFilter(types: readonly string[] = PHL_BUSINESS_EXCLUDED_LICENSE_TYPES): string {
  const list = types.map((t) => `'${t.replace(/'/g, "''")}'`).join(', ');
  return `(licensetype IS NULL OR licensetype NOT IN (${list}))`;
}

/** Round 41: the switch for the Philadelphia 311 probation feed (carto-phl-311). Off unless "1", "true", "on" or "yes" (any case). Server only. */
export const PHL_311_FLAG = 'HOLLER_PHL_311_ENABLED';

export function phl311Enabled(value: string | undefined = typeof process !== 'undefined' ? process.env.HOLLER_PHL_311_ENABLED : undefined): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

/**
 * Philly311 request types worth reading: the words the shared 311 rules (socrata-datasets.ts CIVIC_RULES) tag. Like DC 311 (viol-datasets.ts
 * DC_311_TYPE_WHERE) there is no bare 'RAT' (it matches ADMINISTRATION) and TREE is matched as a word start only, because Philadelphia's
 * busiest types say STREET ("Street Defect", "Street Light Outage"). Literal SQL, no user input.
 */
export const PHL_311_TYPE_KEYWORDS: readonly string[] = [
  'RODENT', 'INFEST', 'PEST', 'GRAFFITI', 'DUMP', 'DEBRIS', 'JUNK', 'BULK', 'HEAT', 'SEWER', 'MOLD', 'VACANT', 'WEED', 'OVERGROWN',
];

export function phl311TypeWhere(field = 'service_name'): string {
  const f = `upper(${field})`;
  return [...PHL_311_TYPE_KEYWORDS.map((k) => `${f} LIKE '%${k}%'`), `${f} LIKE 'TREE%'`, `${f} LIKE '% TREE%'`].join(' OR ');
}

export const CARTO_DATASETS: CartoDataset[] = [
  {
    id: 'carto-phl-permits', city: 'Philadelphia', state: 'PA', table: 'permits', kind: 'permit', subtype: 'permit',
    idField: 'permitnumber', dateField: 'permitissuedate',
    columns: ['permitnumber', 'permittype', 'typeofwork', 'permitdescription', 'approvedscopeofwork', 'permitissuedate', 'contractorname', 'address', 'zip'],
    extraWhere: undefined, minLookbackDays: 2, cadenceMinutes: 360,
    sourceUrl: 'https://opendataphilly.org/datasets/licenses-and-inspections-building-permits/', probation: false, fieldSource: 'sourced',
    note: 'L&I permits. Ordering by permitissuedate without IS NOT NULL puts denied permits (null date) first, so the query filters them out (recon). permitdescription is not in the recon row samples (it is in the field list). opa_owner and contractoraddress1 (name + street text) are never selected. The 3 newest rows in the recon were all Zoning permits; contractorname was empty on 2 of 3.',
    parse: {
      titleFields: ['approvedscopeofwork', 'permittype'],
      textFields: ['approvedscopeofwork', 'permitdescription', 'permittype', 'typeofwork'],
      summaryFields: ['permittype', 'typeofwork'],
      addressFields: ['address'],
      zipField: 'zip',
      contacts: {
        // Column names read from the live recon field list 2026-11-22 (SQL API, SELECT * ... LIMIT 3), not from portal metadata.
        verifiedUrl: PHL_RECON,
        checkedOn: CONTACT_CHECKED,
        fieldStatus: 'sourced',
        site: { addressFields: ['address'], zipField: 'zip' },
        orgs: [{ role: 'contractor', nameFields: ['contractorname'] }],
      },
    },
  },
  {
    id: 'carto-phl-violations', city: 'Philadelphia', state: 'PA', table: 'violations', kind: 'civic', subtype: 'violation',
    idField: 'violationnumber', dateField: 'casecreateddate',
    columns: ['violationnumber', 'casenumber', 'casecreateddate', 'violationcodetitle', 'violationstatus', 'address', 'zip'],
    extraWhere: "violationstatus = 'OPEN'", minLookbackDays: 2, cadenceMinutes: 360,
    sourceUrl: 'https://opendataphilly.org/datasets/licenses-and-inspections-violations/', probation: false, fieldSource: 'sourced',
    note: "L&I violations. violationstatus values OPEN and CLOSED seen in the recon. violationcodetitle (e.g. ALTER EXISTING PLUMBING, EXTERIOR AREA WEEDS, VACANT STRUCTURE & LAND) is the code's fixed title. opa_owner, caseresponsibility and violationcode are never selected. No contacts (violations never get any).",
    parse: {
      titleFields: ['violationcodetitle'],
      textFields: ['violationcodetitle'],
      summaryFields: ['violationcodetitle', 'violationstatus'],
      addressFields: ['address'],
      zipField: 'zip',
    },
  },
  {
    id: 'carto-phl-business', city: 'Philadelphia', state: 'PA', table: 'business_licenses', kind: 'civic', subtype: 'business',
    idField: 'licensenum', dateField: 'initialissuedate',
    columns: ['licensenum', 'licensetype', 'rentalcategory', 'initialissuedate', 'licensestatus', 'legalentitytype', 'legalname', 'business_name', 'address', 'zip'],
    extraWhere: `licensestatus = 'Active' AND ${phlBusinessTypeFilter()}`, minLookbackDays: 7, cadenceMinutes: 360,
    sourceUrl: 'https://opendataphilly.org/datasets/licenses-and-inspections-business-licenses/', probation: true, fieldSource: 'sourced',
    note: 'L&I business licences, initialissuedate = first issue (new licences only). legalentitytype Company / Individual seen in the recon. legalfirstname, legallastname, opa_owner and ownercontact*name are never selected. legalname and business_name survive prepareRow only for Company rows and then only through cleanOrgName. Rental, Limited Lodging Operator, vacant property / lot and other non-business licence types are excluded in SQL (PHL_BUSINESS_EXCLUDED_LICENSE_TYPES; review r13 P2-4, probation samples 2026-12-01); other licence types are kept.',
    prepareRow: phlBusinessPrepare,
    parse: {
      titleFields: [],
      textFields: ['licensetype', 'rentalcategory'],
      summaryFields: ['licensetype', 'rentalcategory'],
      zipField: 'zip',
      contacts: {
        // Column names read from the live recon field list 2026-11-22. Company rows only (prepareRow). ownercontact*name and
        // legalfirst/lastname are never read.
        verifiedUrl: PHL_RECON,
        checkedOn: CONTACT_CHECKED,
        fieldStatus: 'sourced',
        site: { addressFields: ['address'], zipField: 'zip', onlyWithOrganisation: true },
        orgs: [{ role: 'business', nameFields: ['legalname', 'business_name'] }],
      },
    },
  },
  {
    // Round 41: Philadelphia 311 (Philly311), on probation and behind HOLLER_PHL_311_ENABLED (default off).
    id: 'carto-phl-311', city: 'Philadelphia', state: 'PA', table: 'public_cases_fc', kind: 'civic', subtype: '311',
    idField: 'service_request_id', dateField: 'requested_datetime',
    columns: ['service_request_id', 'requested_datetime', 'service_name', 'status', 'zipcode'],
    extraWhere: phl311TypeWhere(), minLookbackDays: 2, cadenceMinutes: 180,
    sourceUrl: 'https://opendataphilly.org/datasets/311-service-and-information-requests/', probation: true, schemaUnverified: true,
    fieldSource: 'assumed', flag: PHL_311_FLAG,
    note: 'ON PROBATION (round 41) and OFF unless HOLLER_PHL_311_ENABLED is on. "311 Service and Information Requests", City of Philadelphia, Carto table public_cases_fc (OpenDataPhilly and data.gov catalogue entries name the dataset; the table name is the one the City\'s Carto examples query) [3P]. Column names are the Open311 GeoReport v2 names Philly311 publishes (service_request_id, requested_datetime, service_name, status, zipcode) and were NOT read from the table here [A]: a wrong name is reported as "schema mismatch" with the table\'s real column names, so one run gives the fix. Never selected: address (311 summaries carry no address, like Chicago 311), subject, status_notes and description (free text that can name a resident), media_url, agency_responsible. Server-side narrowing to request types that can name a trade (PHL_311_TYPE_KEYWORDS), re-checked client side by the shared 311 rules.',
    parse: {
      titleFields: ['service_name'],
      textFields: ['service_name'],
      summaryFields: ['service_name', 'status', 'zipcode'],
      zipField: 'zipcode',
    },
  },
];
