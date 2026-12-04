import type { ContactSpec } from '@/lib/contacts/extract';
import type { ArcgisDataset } from './arcgis-datasets';
import type { SocrataDataset } from './socrata-datasets';
import { isCompanyForm, isPremisesNaics, isStorefrontNaics } from './next-filters';
import { cleanBusinessName } from '@/lib/contacts/trade-name';

/**
 * ROUND 20 NEXT: new-business feeds (Texas Comptroller sales-tax outlets, TABC pending liquor applications, Miami-Dade business tax, Phoenix
 * liquor licences) and certificates of occupancy (Los Angeles, New York, Washington DC). EVERY entry is ON PROBATION (`probation: true`) with
 * `schemaUnverified: true`, exactly like the round 19 coverage feeds (coverage-datasets.ts): its rows go to holler_source_samples only, never
 * to a member, a card, an email, a public page or a count, until the owner has read real samples (GET /api/admin/coverage-probe?source=<id>)
 * and promoted it (LAUNCH.md, "Round 20 next sources").
 *
 * Provenance: /home/claude/gates/r20/SCOUT-research.md (2026-11-22). NO data row was pulled from any of these sources and no Socrata column list
 * was read in this unit (shell curl cannot reach the portals). Research tags per column:
 *   [O]  the research opened the publisher's own page or layer and read the field list
 *   [3P] a third-party page (data.gov catalogue, firecrawl dictionaries)
 *   [A]  assumed (Socrata's usual lower_snake form of a published column title, or a guess)
 * The adapter treats a missing id or date column as "schema mismatch: expected <col>" (an error the sources report shows); any other missing
 * column leaves its field empty (ArcGIS: never asked for; Socrata: $select refuses an unknown column with HTTP 400, also reported as a
 * schema mismatch).
 *
 * PRIVACY (round 20 rules):
 *   - Texas Comptroller: Taxpayer Name and Taxpayer Address are NEVER requested. A row is dropped before anything is built unless its
 *     organisation type reads as a company form (next-filters.ts isCompanyForm: sole owners, individuals and unknown values are dropped;
 *     fail closed) and its NAICS code is a storefront sector (722, 44-45, 811, 812). The taxpayer number is used only inside a KEYED
 *     external id (hashId: HMAC with a server secret, lib/signals/id-key.ts; no secret, no request). The outlet name is a business name: it is stored (private contacts) only when it passes the licence name rule.
 *   - TABC: the owner column is NEVER requested; same company-form and name rules.
 *   - Miami-Dade business tax: OWNERNAME, MAILNAME, MAIL* and EMAIL are NEVER requested. BUSNAME and PHONENO go through the licence name rule
 *     (a phone is kept only next to a name that passed).
 *   - Phoenix liquor: only the licence, series, address and date columns; the licensee/agent columns are never named.
 *   - Certificates of occupancy: no applicant, owner, occupant, permittee or agent column is ever named (DC PROPERTY_OWNER, OWNER_ADDRESS,
 *     PERMISSION_GRANTED_TO and TRADING_AS are never in outFields). A contractor name is a business only through the existing name rules. A
 *     residential certificate prints its block only and a home occupation nothing (review fix P2-3; New York: every row, no type column).
 *   - Review fix P1-2: every Socrata source here sends its column allow-list ($select) on every request, also after promotion (selectOnly).
 *   - A new-business card prints the business PREMISES address only when its name passed (socrata-datasets.ts `premises`); a CO card prints
 *     the building address through lib/contacts cleanAddress (strictAddress).
 */

const CHECKED = '2026-11-22';
const D = (domain: string, id: string) => `https://${domain}/api/views/${id}.json`;
const M = (layerUrl: string) => `${layerUrl}?f=json`;

/** lib/geo/metros.ts centres. */
const DFW_CENTRE = { lat: 32.7831, lon: -96.8067 } as const;
const HOU_CENTRE = { lat: 29.7633, lon: -95.3633 } as const;

// ---- Texas Comptroller "Active Sales Tax Permit Holders" (jrea-zgmq) ------------------------------------------------------------------

/** Texas Comptroller county numbers (alphabetical, 001 Anderson ... 254 Zavala) [A]. Inside or reaching into 25 miles of the centre. */
const DFW_COUNTIES = ['057', '043', '061', '220']; // Dallas, Collin, Denton, Tarrant (Arlington; Fort Worth rows fall outside the ZIP radius)
const HOU_COUNTIES = ['101', '079', '020']; // Harris, Fort Bend (Sugar Land), Brazoria (Pearland)
const countyIn = (field: string, codes: string[]) => `${field} in (${[...codes, ...codes.map((c) => String(Number(c)))].map((c) => `'${c}'`).join(',')})`;

const TX_SALES_COLUMNS = '[O, 2026-12-04 scan] outlet_name, outlet_address, outlet_city, outlet_zip_code, outlet_county_code, outlet_naics_code, outlet_permit_issue_date, taxpayer_number, outlet_number, taxpayer_organization_type (the portal refused taxpayer_organizational_type and listed its 19 columns; every column read here is in that list)';

/**
 * The Comptroller's organisation-type column. Round 46: renamed from the guessed taxpayer_organizational_type; the portal's own column list
 * (quoted in the 2026-12-04 health email) has taxpayer_organization_type.
 */
export const TX_SALES_ORG_TYPE = 'taxpayer_organization_type';

/** A Texas sales-tax outlet is kept only for a company form and a storefront NAICS sector (fail closed on blank or unknown). */
export const txSalesKeep = (get: (f: string) => string) => isCompanyForm(get(TX_SALES_ORG_TYPE)) && isStorefrontNaics(get('outlet_naics_code'));

/** The outlet as a business: its name through the licence name rule; its address only next to a name that passed. Never the taxpayer. */
export const TX_SALES_PREMISES: ContactSpec = {
  verifiedUrl: 'https://comptroller.texas.gov/transparency/open-data/recent-sales-tax-permits',
  checkedOn: CHECKED,
  fieldStatus: 'assumed',
  assumedFields: ['outlet_name', 'outlet_address', 'outlet_city', 'outlet_zip_code'],
  orgs: [{ role: 'business', nameFields: ['outlet_name'], storefront: true }],
  // Round 46: the outlet is stored and printed at BLOCK level ("1800 block of ELM ST"): only building permits keep an exact address.
  site: { addressFields: ['outlet_address'], cityField: 'outlet_city', zipField: 'outlet_zip_code', onlyWithOrganisation: true, blockLevel: true },
};

function txSales(id: string, city: string, near: { lat: number; lon: number }, counties: string[]): SocrataDataset {
  return {
    id, city, state: 'TX', tz: 'America/Chicago', domain: 'data.texas.gov', datasetId: 'jrea-zgmq', label: 'Texas open data: new sales tax permits',
    kind: 'civic', subtype: 'business', idField: 'outlet_number', idFields: ['taxpayer_number', 'outlet_number'], hashId: true,
    dateField: 'outlet_permit_issue_date', zipField: 'outlet_zip_code', zipCentroid: { near, maxMi: 30 },
    titleFields: [], textFields: ['outlet_naics_code'], summaryFields: [], naicsField: 'outlet_naics_code', naicsText: true,
    // Review fixes: the keep columns are requested (P1-1); the allow-list stays after promotion (P1-2); the premises address is printed
    // only for a commercial-premises NAICS class (P2-2).
    keepRow: txSalesKeep, keepFields: [TX_SALES_ORG_TYPE, 'outlet_naics_code'], selectOnly: true,
    premises: TX_SALES_PREMISES, premisesWhen: (get) => isPremisesNaics(get('outlet_naics_code')), contacts: TX_SALES_PREMISES,
    extraWhere: countyIn('outlet_county_code', counties),
    lookbackOverride: 7, maxPages: 3, windowForwardDays: 0, cadenceMinutes: 720,
    verified: true, probation: true, schemaUnverified: true, verifiedUrl: D('data.texas.gov', 'jrea-zgmq'), fieldSource: 'assumed',
    note: `ON PROBATION (round 20 NEXT). Texas Comptroller "Active Sales Tax Permit Holders", statewide, catalogue modified 2026-10-24 [3P]; the Comptroller page lists the columns [O] and says its "recent" report covers the week before its update; refresh cadence not stated. Socrata field names ${TX_SALES_COLUMNS}. Volume [A]: about 2,000-2,500 new outlets a week statewide, 100-200 a week per metro after the NAICS filter. County codes in the query are [A] (both '057' and '57' forms). Rows are placed at the outlet ZIP centroid (no coordinates). Taxpayer Name and Address are never requested; sole proprietors are dropped before storage (keepRow).`,
  };
}

// ---- TABC "Pending Original New License Applications" (mxm5-tdpj), the backup -----------------------------------------------------

/**
 * The ONE business name rule TABC uses, for the keep rule and for the stored name alike (round 46 review P2-4): the extraction calls
 * cleanBusinessName with { ownerNames: [], storefront: true } (extract.ts, OrgSpec.storefront, no ownerNameFields), and so does tabcKeep.
 */
export const TABC_NAME_RULE = { ownerNames: [] as string[], storefront: true } as const;

/**
 * TABC keep rule. Round 46: the dataset no longer has ownership_type (2026-12-04 health email: the portal refused it and listed its 26
 * columns), so the company-form test is gone with it. A row is now kept only when its TRADE NAME passes the business name rule
 * (lib/contacts/trade-name.ts cleanBusinessName: a legal form, or a business name with no person-name word, possessive or initial, and no
 * home-based activity). Fails closed: a blank or person-like trade name drops the row before anything is built. The owner column is
 * still never requested.
 */
export const tabcKeep = (get: (f: string) => string) => cleanBusinessName(get('trade_name'), TABC_NAME_RULE) !== null;

export const TABC_PREMISES: ContactSpec = {
  verifiedUrl: 'https://catalog.data.gov/dataset/pending-original-new-primary-and-subordinate-license-applications',
  checkedOn: CHECKED,
  fieldStatus: 'assumed',
  // Round 46 review P1-1: the dataset has two address blocks. `address`, `address_2`, `city`, `state`, `zip`, `country` and `county` sit next
  // to `owner` and `phone`: the APPLICANT's contact block (it may be an owner's home). The `proposed_*` block is the location being licensed.
  // Only the proposed block is ever read (site, ZIP placement and the county filter), and only proposed_loc_line_1 (line 2 is a suite or
  // unit). The site is stored at BLOCK level. address, address_2, city, zip, county, phone and owner are never requested.
  assumedFields: ['proposed_loc_line_1', 'proposed_city', 'proposed_zip'],
  orgs: [{ role: 'business', nameFields: ['trade_name'], storefront: TABC_NAME_RULE.storefront }],
  site: { addressFields: ['proposed_loc_line_1'], cityField: 'proposed_city', zipField: 'proposed_zip', onlyWithOrganisation: true, blockLevel: true },
};

/** Round 46 review P1-1: the applicant's own contact columns. Never in a TABC request, a keep rule, a site or a filter. */
export const TABC_APPLICANT_COLUMNS = ['address', 'address_2', 'city', 'state', 'zip', 'country', 'county', 'phone', 'owner'] as const;

function tabc(id: string, city: string, near: { lat: number; lon: number }, counties: string[]): SocrataDataset {
  return {
    id, city, state: 'TX', tz: 'America/Chicago', domain: 'data.texas.gov', datasetId: 'mxm5-tdpj', label: 'Texas open data: pending liquor license applications',
    // Round 46: received_date and ownership_type are gone (2026-12-04 column list). The date is submission_date (application_submission_date
    // is the other candidate); its type was not read, so a wrong one shows as a schema mismatch or a quiet note, never as stored rows.
    // Review P2-2: if submission_date turns out to be text, the window compares strings and matches nothing: dateTypeUnconfirmed makes a
    // quiet run say "date column type unconfirmed" instead of blaming an unreadable newest record.
    kind: 'civic', subtype: 'business', idField: 'application_id', dateField: 'submission_date', dateTypeUnconfirmed: true, zipField: 'proposed_zip', zipCentroid: { near, maxMi: 30 },
    titleFields: [], textFields: ['license_type'], summaryFields: ['license_type'],
    keepRow: tabcKeep, keepFields: ['trade_name'], selectOnly: true, premises: TABC_PREMISES, contacts: TABC_PREMISES,
    // On-premise alcohol (a bar or restaurant) is a food premises: pest control too. Package stores and distributors are not.
    extraRules: [{ re: /mixed beverage|on.?premise|food and beverage|restaurant|brewpub|wine and malt beverage retailer|beer retailer/i, add: ['pest-control'], unless: /package|off.?premise|distributor|wholesal|manufactur|carrier/i }],
    extraWhere: `upper(proposed_county) in (${counties.map((c) => `'${c}'`).join(',')})`,
    lookbackOverride: 14, windowForwardDays: 0, cadenceMinutes: 720,
    verified: true, probation: true, schemaUnverified: true, verifiedUrl: D('data.texas.gov', 'mxm5-tdpj'), fieldSource: 'assumed',
    note: 'ON PROBATION (round 20 NEXT, backup for the sales-tax outlets). TABC "Pending Original New Primary and Subordinate License Applications": received or in review, "current through midnight of the previous day", renewals excluded; catalogue modified 2026-10-26 [3P]. Round 46: column names checked against the portal\'s own list (2026-12-04 health email) [O]: application_id, submission_date, license_type, trade_name, proposed_loc_line_1, proposed_city, proposed_zip, proposed_county all exist; received_date and ownership_type do not. Only the proposed (licensed) location is read, at block level; the applicant block (address, address_2, city, zip, county, phone, owner) is never requested; an application whose trade name does not pass the business name rule is dropped before storage (keepRow, fail closed).',
  };
}

// ---- Certificates of occupancy (Socrata) -----------------------------------------------------------------------------------------------

/** Round 46: the LA certificate's site address is the house number plus the street name (the old single `address` column is gone). */
export const LA_CO_ADDRESS_FIELDS = ['address_start', 'street_name'];

const LA_CO_CONTACTS: ContactSpec = {
  verifiedUrl: D('data.lacity.org', '3f9m-afei'),
  checkedOn: '2026-12-04',
  fieldStatus: 'assumed',
  // contractors_business_name, address_start and street_name are in the portal's own list (2026-12-04) [O]; zip_code was past the part
  // of the list the email quotes ("and 13 more") [A].
  assumedFields: ['zip_code'],
  site: { addressFields: LA_CO_ADDRESS_FIELDS, zipField: 'zip_code' },
  // The contractor licence number is NOT read (a licence can belong to a sole proprietor; tests/contacts/permit-sources.test.ts).
  // applicant_first_name, applicant_last_name, applicant_business_name and principal_* are never named.
  orgs: [{ role: 'contractor', nameFields: ['contractors_business_name'] }],
};

// 2026-12-01: site columns checked against the live column list (api/views/pkdm-hqz6.json): the ZIP column is zip_code (postcode does not exist).
const NYC_CO_CONTACTS: ContactSpec = {
  verifiedUrl: D('data.cityofnewyork.us', 'pkdm-hqz6'),
  checkedOn: '2026-12-01',
  fieldStatus: 'sourced',
  site: { addressFields: ['house_no', 'street_name'], zipField: 'zip_code' },
};

export const NEXT_SOCRATA_DATASETS: SocrataDataset[] = [
  txSales('socrata-txsales-dallas-business', 'Dallas', DFW_CENTRE, DFW_COUNTIES),
  txSales('socrata-txsales-houston-business', 'Houston', HOU_CENTRE, HOU_COUNTIES),
  tabc('socrata-tabc-dallas-business', 'Dallas', DFW_CENTRE, ['DALLAS', 'COLLIN', 'DENTON', 'TARRANT']),
  tabc('socrata-tabc-houston-business', 'Houston', HOU_CENTRE, ['HARRIS', 'FORT BEND', 'BRAZORIA']),
  {
    id: 'socrata-la-occupancy-permits', city: 'Los Angeles', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.lacity.org', datasetId: '3f9m-afei', label: 'Los Angeles open data: certificates of occupancy',
    // Round 46 (2026-12-04 column list): address -> address_start + street_name, latitude/longitude -> latitude_longitude (read as a point
    // object or as "lat, lon" text, whichever the portal sends), contractor_business_name -> contractors_business_name. cofo_issue_date is
    // still there. work_description and zip_code were past the quoted part of the list [A]: a wrong one is a schema mismatch.
    kind: 'permit', subtype: 'permit', idField: 'cofo_number', dateField: 'cofo_issue_date', locationField: 'latitude_longitude', latLonTextField: 'latitude_longitude',
    occupancy: { typeFields: ['permit_sub_type', 'permit_type'] }, selectOnly: true,
    titleFields: ['permit_sub_type', 'permit_type'], textFields: ['permit_type', 'permit_sub_type', 'work_description'], freeTextFields: ['work_description'],
    summaryFields: ['permit_sub_type'], addressFields: LA_CO_ADDRESS_FIELDS, zipField: 'zip_code', strictAddress: true, contacts: LA_CO_CONTACTS,
    lookbackOverride: 14, maxPages: 2, windowForwardDays: 0, cadenceMinutes: 720,
    verified: true, probation: true, schemaUnverified: true, verifiedUrl: D('data.lacity.org', '3f9m-afei'), fieldSource: 'assumed',
    note: 'ON PROBATION (round 20 NEXT; columns remapped 2026-12-04 from the portal\'s own list, unproven until a run stores samples). LADBS "Building and Safety Certificate of Occupancy", modified 2026-11-16 [3P]; LADBS loads new certificates weekly on Mondays [3P]. Columns per a third-party dictionary [3P] (permit_number, cofo_number, address, ZIP, lat/lon, permit type/class, description, valuation, housing units, issued and completed dates, contractor company and licence); the Socrata spellings used here are [A]. 14 day window: weekly loads. work_description is classified but never printed. Each row is a certificate of occupancy: stage certificate_of_occupancy, occupancy trades.',
  },
  {
    id: 'socrata-nyc-occupancy-permits', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: 'pkdm-hqz6', label: 'New York City open data: certificates of occupancy',
    // 2026-12-01 (timeout fix): c_of_o_issuance_date is a TEXT column ("11/27/26  9:41:59 AM"), so `c_of_o_issuance_date > '2026-11-17T…'`
    // compared strings: it matched nothing and made the portal scan and sort the whole table until the request timed out (17 runs in a row).
    // The window and order now use submitted_date (a real calendar_date); the issuance day is read in code (dateFormat 'mdy').
    kind: 'permit', subtype: 'permit', idField: 'c_of_o_number', dateField: 'c_of_o_issuance_date', dateFormat: 'mdy',
    queryDateField: 'submitted_date', maxRecordAgeDays: 30, latField: 'latitude', lonField: 'longitude',
    // Review fix P2-3: no building-type column is known, so every row is treated as residential (block level only).
    occupancy: { typeFields: ['c_of_o_filing_type'], unknownType: true }, selectOnly: true,
    titleFields: ['c_of_o_filing_type'], textFields: ['c_of_o_filing_type', 'c_of_o_status'], summaryFields: ['c_of_o_status', 'borough'],
    addressFields: ['house_no', 'street_name'], zipField: 'zip_code', strictAddress: true, addressRule: 'nyc', contacts: NYC_CO_CONTACTS,
    lookbackOverride: 14, windowForwardDays: 0, cadenceMinutes: 720,
    verified: true, probation: true, schemaUnverified: true, verifiedUrl: D('data.cityofnewyork.us', 'pkdm-hqz6'), fieldSource: 'sourced',
    note: 'ON PROBATION (round 20 NEXT; timeout repaired 2026-12-01). NYC DOB NOW "Certificate of Occupancy", rowsUpdatedAt 2026-11-28 [O]. EVERY column read here was checked on 2026-12-01 against the live column list (api/views/pkdm-hqz6.json, 24 columns) and live rows [O]: c_of_o_number (one per certificate, "1091084-0000008"; job_filing_name repeats across a job\'s certificates), c_of_o_issuance_date (TEXT, "MM/DD/YY h:mm:ss AM"), submitted_date (calendar_date, the query window), c_of_o_filing_type, c_of_o_status, borough, house_no, street_name, zip_code (was the guessed postcode), latitude, longitude. The dataset has no owner, applicant or other person column [O]. Live volume [O]: 688 certificates submitted 2026-11-01 to 2026-11-28, all "CO Issued" (Renewal Without Change 601, Renewal With Change 34, Final 29, Initial 24), so one page of 500 covers the 14 day window. Rows whose issuance day is older than 30 days are dropped. Streets come with padded numbers ("WEST   84 STREET"), so the New York address rule reads them (block level only). schemaUnverified stays true on purpose: it keeps the 8 s request timeout and the schema-mismatch report a probation run needs.',
  },
];

// ---- ArcGIS: Miami-Dade business tax, Phoenix liquor licences, DC certificates of occupancy --------------------------------------------

export const MIAMIDADE_BUSINESS = 'https://gisweb.miamidade.gov/arcgis/rest/services/BusinessTracker/MapServer/0';
export const PHOENIX_LIQUOR_RESTAURANTS = 'https://maps.phoenix.gov/pub/rest/services/public/LIQUOR_RACMap/MapServer/11';
export const DC_OCCUPANCY = 'https://maps2.dcgis.dc.gov/DCGIS/rest/services/DCGIS_DATA/Business_Licensing_and_Grants_WebMercator/FeatureServer/46';

/** Miami-Dade: NEWBUS must say new (Y, YES, TRUE, T, 1, NEW; any case). Fails closed on a blank or other value. */
export const miamiNewBusiness = (get: (f: string) => string) => /^(?:y|yes|true|t|1|new)$/i.test(get('NEWBUS').replace(/\s+/g, ''));

const MIAMI_BUSINESS_SPEC: ContactSpec = {
  verifiedUrl: M(MIAMIDADE_BUSINESS),
  checkedOn: CHECKED,
  fieldStatus: 'sourced',
  orgs: [{ role: 'business', nameFields: ['BUSNAME'], phoneField: 'PHONENO', homeFields: ['CLASSDESC', 'OCCDESC'], storefront: false }],
  site: { addressFields: ['BUSADDR1'], cityField: 'BUSCITY', zipField: 'ZIPCODE', onlyWithOrganisation: true },
};

const PHOENIX_LIQUOR_SPEC: ContactSpec = {
  verifiedUrl: M(PHOENIX_LIQUOR_RESTAURANTS),
  checkedOn: CHECKED,
  fieldStatus: 'assumed',
  assumedFields: ['BUSINESS_NAME', 'ADDRESS', 'ZIP'],
  orgs: [{ role: 'business', nameFields: ['BUSINESS_NAME'], storefront: true }],
  site: { addressFields: ['ADDRESS'], zipField: 'ZIP', onlyWithOrganisation: true },
};


export const NEXT_ARCGIS_DATASETS: ArcgisDataset[] = [
  {
    id: 'arcgis-miamidade-business', city: 'Miami-Dade County', state: 'FL', tz: 'America/New_York', layerUrl: MIAMIDADE_BUSINESS,
    countyAnchor: { lat: 25.7743, lon: -80.1937 },
    kind: 'civic', subtype: 'business', idField: 'OBJECTID', dateField: 'BUSSDATE', dateType: 'date', latField: 'LAT', lonField: 'LON',
    titleFields: [], textFields: ['CLASSDESC', 'CATGRYNAME', 'OCCDESC'], summaryFields: ['CATGRYNAME', 'CLASSDESC'], zipField: 'ZIPCODE',
    keepRow: miamiNewBusiness, keepFields: ['NEWBUS'], premises: MIAMI_BUSINESS_SPEC, contacts: MIAMI_BUSINESS_SPEC,
    windowForwardDays: 0, cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true,
    verifiedUrl: M(MIAMIDADE_BUSINESS), checkedOn: CHECKED, fieldSource: 'sourced',
    note: 'ON PROBATION (round 20 NEXT). Miami-Dade "BusinessTracker" Local Business Tax layer 0, point layer, max 1,000 rows a page. Fields [O]: BUSNAME, BUSADDR1-3, BUSCITY, ZIPCODE, GEOADDR, BUSSDATE (start date), BUSCDATE, NEWBUS, CLASSCODE/CLASSDESC, CATGRYNAME, OCCDESC, BUSNAICSCD, PHONENO, EMAIL, LAT/LON, ACCSTATUS. OBJECTID as the id is [A] (every ArcGIS layer has an object id; it may change on a full reload). Update cadence not stated [A]. NEWBUS values are [A]: a row is kept only when it reads as new (fail closed). OWNERNAME, MAILNAME, MAIL* and EMAIL are NEVER requested.',
  },
  {
    id: 'arcgis-phoenix-liquor-business', city: 'Phoenix', state: 'AZ', tz: 'America/Phoenix', layerUrl: PHOENIX_LIQUOR_RESTAURANTS, label: 'Phoenix open data: restaurant liquor licenses',
    kind: 'civic', subtype: 'business', idField: 'LICENSE_NUMBER', dateField: 'ISSUE_DATE', dateType: 'date',
    titleFields: [], textFields: ['LICENSE_TYPE', 'SERIES'], summaryFields: ['LICENSE_TYPE'], zipField: 'ZIP',
    // The layer is the series 12 (restaurant) group: every row is a food premises.
    extraRules: [{ re: /./, add: ['pest-control'] }],
    premises: PHOENIX_LIQUOR_SPEC, contacts: PHOENIX_LIQUOR_SPEC, lookbackOverride: 30,
    windowForwardDays: 0, cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true,
    verifiedUrl: M(PHOENIX_LIQUOR_RESTAURANTS), checkedOn: CHECKED, fieldSource: 'assumed',
    // Round 46: RETIRED while HOLLER_RETIRED_FEEDS_ENABLED is on (lib/signals/retired-sources.ts). The layer's real fields (2026-12-04):
    // LICENSE_SERIES, LICENSE_STATUS, LICENSE_TYPE, STATE_LICENSE, ACCOUNT_ID, AGENT_NAME, BUSINESS_ADDRESS, BUSINESS_NAME, COUNCIL_DISTRICT,
    // JURISDICTION, OBJECTID, SHAPE, X_COORDINATE, Y_COORDINATE, ZIP_CODE. No date column, so no window and no record date. AGENT_NAME is a
    // person and must never be read.
    note: 'ON PROBATION (round 20 NEXT). City of Phoenix LIQUOR_RACMap MapServer: 14 layers, one per licence series, "all liquor license applicants and licensees grouped by license series number", updates hourly [O, service description]. The layer index of series 12 (restaurant) and EVERY field name here are ASSUMED [A]: LICENSE_NUMBER, ISSUE_DATE, LICENSE_TYPE, SERIES, BUSINESS_NAME, ADDRESS, ZIP. 30 day window: an issued restaurant licence is a slow trickle. Licensee and agent columns are never named.',
  },
  {
    id: 'arcgis-dc-occupancy-permits', city: 'Washington', state: 'DC', tz: 'America/New_York', layerUrl: DC_OCCUPANCY, label: 'Washington open data: certificates of occupancy',
    kind: 'permit', subtype: 'permit', idField: 'OBJECTID', dateField: 'ISSUE_DATE', dateType: 'date',
    occupancy: { typeFields: ['APPROVED_ZONING_USE', 'DESCRIPTION_OF_OCCUPANCY'] }, keepQuadrant: true,
    titleFields: ['APPROVED_ZONING_USE'], textFields: ['DESCRIPTION_OF_OCCUPANCY', 'APPROVED_ZONING_USE'], freeTextFields: ['DESCRIPTION_OF_OCCUPANCY'],
    summaryFields: ['APPROVED_ZONING_USE'], addressFields: ['ADDRESS'], strictAddress: true,
    // Review fix P2-3: no contact spec at all. The occupant columns (PERMISSION_GRANTED_TO, TRADING_AS) are never requested, and the private
    // site would lose the quadrant (lib/contacts cleanAddress): the public summary carries the address with its quadrant instead.
    lookbackOverride: 14, windowForwardDays: 0, cadenceMinutes: 720, verified: true,
    verifiedUrl: M(DC_OCCUPANCY), checkedOn: CHECKED, fieldSource: 'sourced',
    note: 'LIVE since 2026-12-01 (owner read the samples; was round 20 NEXT probation). DC "Certificate of Occupancy" FeatureServer layer 46, catalogue modified 2026-11-17 [3P], max 2,000 rows a page. Fields [O]: ADDRESS, ISSUE_DATE, PERMISSION_GRANTED_TO, TRADING_AS, DESCRIPTION_OF_OCCUPANCY, APPROVED_ZONING_USE, OCCUPANCY_LOAD, PROPERTY_OWNER, OWNER_ADDRESS. OBJECTID as the id is [A]. PROPERTY_OWNER, OWNER_ADDRESS, PERMISSION_GRANTED_TO and TRADING_AS (owner and occupant) are NEVER in outFields. A residential certificate prints its block only, a home occupation nothing; the quadrant (NW, NE, SW, SE) is kept. DESCRIPTION_OF_OCCUPANCY is classified but never printed (free text).',
  },
];

/** Every source id this unit added that is still on probation, for the probation list, the probe and the tests (a promoted one, such as
 * arcgis-dc-occupancy-permits since 2026-12-01, drops out of this list; NEXT_PROMOTED_IDS lists those). */
export const NEXT_SOURCE_IDS: readonly string[] = [...NEXT_SOCRATA_DATASETS, ...NEXT_ARCGIS_DATASETS].filter((d) => d.probation).map((d) => d.id);
/** Sources of this unit that were taken live by the owner. */
export const NEXT_PROMOTED_IDS: readonly string[] = [...NEXT_SOCRATA_DATASETS, ...NEXT_ARCGIS_DATASETS].filter((d) => !d.probation).map((d) => d.id);
