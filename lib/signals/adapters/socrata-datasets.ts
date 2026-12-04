import type { CategoryId } from '@/lib/signals/categories';
import type { ContactSpec } from '@/lib/contacts/extract';
import { VIOL_SOCRATA_DATASETS } from './viol-datasets';
import { PROPERTY_CONDITION_311_RE, type Site311Rule } from '@/lib/signals/site-311';
import { NEXT_SOCRATA_DATASETS } from './next-datasets';

/**
 * Config for the Socrata (SODA) adapters. Every dataset id and field name below was read from the
 * portal's own metadata endpoint (https://<domain>/api/views/<id>.json) on 2026-11-16 via WebFetch.
 * `verifiedUrl` is the exact URL checked. Datasets with `verified: false` are disabled by default.
 *
 * Label key:  sourced = read from the portal metadata (column names + types)
 *             assumed = inferred (value vocabularies such as permit_type text, failure rules)
 */

export type SocrataSubtype = 'permit' | '311' | 'inspection' | 'business' | 'violation' | 'event-permit';

export interface CategoryRule {
  re: RegExp;
  add: CategoryId[];
  severity?: 1 | 2 | 3;
  /** The rule does not apply when this also matches the text. */
  unless?: RegExp;
}

/**
 * One categorical summary column of an inspection dataset (round 5 FIX-E). The public summary of an inspection row holds only values
 * from these columns: a value in the FIXED `values` list (printed in the list's spelling), a score of 1 to 3 digits, or a one-letter
 * grade. Anything else in the column is dropped. Value lists are the known vocabulary of each portal (assumed from its documentation).
 */
export interface InspectionSummaryField {
  field: string;
  kind: 'list' | 'score' | 'grade';
  values?: readonly string[];
}

export interface SocrataDataset {
  /** Adapter id and signal `source`. */
  id: string;
  city: string;
  state: string;
  domain: string;
  /** IANA zone of the portal's floating (zoneless) timestamps; they hold local wall-clock time. */
  tz: string;
  datasetId: string;
  kind: 'permit' | 'civic' | 'event';
  subtype: SocrataSubtype;
  /** Row field that uniquely identifies the record (combined with the date for inspections). */
  idField: string;
  /** Datasets with no single id column: these fields are joined with ':' to build the external id. */
  idFields?: string[];
  /** calendar_date column used for $where / $order. */
  dateField: string;
  latField?: string;
  lonField?: string;
  /** Socrata `location`/`point` column ({latitude,longitude} or GeoJSON Point). */
  locationField?: string;
  /** Text column that holds "(lat, lon)" (Dallas). Format assumed. */
  latLonTextField?: string;
  /** County-level feeds only: a point inside the county (the county seat). Used to say which city pages the rows land on. */
  countyAnchor?: { lat: number; lon: number };
  /** Used only when the dataset has no usable coordinates: city centre, flagged approx in `data`. */
  fallbackCenter?: { lat: number; lon: number };
  /** Fields joined to build the title. First non-empty for permits, all unique for 311. */
  titleFields: string[];
  /** Fields concatenated and fed to the category rules and classifyText. */
  textFields: string[];
  /** Permits only: text fields documented as a mix of street address, description and name (see arcgis-datasets.ts). */
  mixedTextFields?: string[];
  /**
   * Title or summary columns that hold free text people typed (311 details, complaint descriptions). They may be classified but are
   * never printed; a 311 or violation title then uses fixed words for its trades (permit-privacy.ts civicLabel).
   */
  freeTextFields?: string[];
  summaryFields: string[];
  addressFields?: string[];
  /** Overrides the default lookback (days) of the $where window. */
  lookbackOverride?: number;
  /**
   * Portals that publish in weekly batches (Los Angeles building permits) put well over 500 rows in one window. With maxPages > 1 the adapter
   * reads up to this many pages of 500 rows (newest first, id as tie-breaker so pages do not overlap). Default 1 page.
   */
  maxPages?: number;
  /** When set, adds `dateField <= now + N days` (0 = never in the future). Needed for upcoming events and for portals that carry future-dated rows. */
  windowForwardDays?: number;
  /** Event permits: column holding the end of the event, used as expiresAt. */
  endDateField?: string;
  /** Business name field (inspections). Read only into the private contacts spec; the public inspection path never reads it. */
  nameField?: string;
  /** Inspections only: the categorical summary columns and their fixed value lists. Nothing else reaches the public summary. */
  inspectionSummary?: InspectionSummaryField[];
  zipField?: string;
  /**
   * Business feeds with no license-type text: a NAICS code column. Its first two digits name a sector (NAICS_SECTORS), which becomes the
   * title and summary ("New business license in San Francisco: Food service"). The code itself is never stored.
   */
  naicsField?: string;
  /** Raw SoQL appended with AND. Only used when the column type is sourced. */
  extraWhere?: string;
  /** 311 only: server-side narrowing on this text column with upper(col) like '%KEYWORD%'. */
  typeFilterField?: string;
  /** Inspections only: true when the row counts as a failed / critical inspection. */
  isFailure?: (row: Record<string, unknown>) => boolean;
  cadenceMinutes: number;
  verified: boolean;
  /** Probation: the adapter built from this config keeps its rows in holler_source_samples only (Adapter.probation) and is not listed as live anywhere. */
  probation?: boolean;
  /**
   * Round 45: a default-off switch (lib/signals/launch-switches.ts). The adapter is fetched only while the switch is on (Adapter.enabled,
   * read at call time); off, the scan reports it as skipped with the switch's name.
   */
  flag?: string;
  /**
   * Round 45 (HOLLER_NYC_HEAT_LIVE), with hpdOrders: keep ONLY heat and hot water orders (data.hpd 'heat' or 'hot-water'; any other order is
   * dropped by the keep rule and counted as such) and tag each with its own trade only (heat: hvac, hot water: plumbing), whatever else the
   * order text names.
   */
  hpdHeatOnly?: true;
  /**
   * Round 45: SoQL appended with AND, built for the scan's clock (a filter that names today's date). Literal, no user input. Montgomery's
   * uncorrected-violation rule (viol-datasets.ts montgomeryUncorrectedWhere).
   */
  extraWhereAt?: (now: Date) => string;
  /**
   * Round 45, probation sources with a filter: when the window returns no row, ONE count of the window WITHOUT the filter tells "the
   * filter matched nothing" from "the window is empty"; these words say what the filter drops ("every one has a corrected date").
   */
  windowCountWhy?: string;
  /**
   * Round 46: the newest-record read of a quiet probation run (socrata.ts newestSocrataRecord) looks only at the last N days. A very large
   * dataset (NYC HPD, millions of rows) could not sort the whole table in the read's 4 s, so the note said "could not be read"; a bounded
   * read sorts N days only. An empty bounded read is said as "no record in the last N days". Absent: the whole dataset, as before.
   */
  newestProbeDays?: number;
  /**
   * Round 46 (review P2-2): the date column's TYPE was not read (TABC submission_date). If it is text, the `>` window compares strings and
   * matches nothing, and the newest-record read cannot parse what it gets: a quiet run then says "date column type unconfirmed" instead
   * of blaming an unreadable newest record.
   */
  dateTypeUnconfirmed?: boolean;
  /**
   * Round 46 (review P2-1): the $order, replacing the built-in one (`<date> DESC`, plus the id as a tiebreak when paged). Used where the
   * date column cannot order the rows (Dallas: every row shares one :updated_at after a reload). Must end in a unique column.
   */
  orderBy?: string;
  verifiedUrl: string;
  fieldSource: 'sourced' | 'assumed';
  note?: string;
  /**
   * Who to contact (private: written to holler_signal_contacts, never to the public row). Only columns read from the portal's own
   * column list (contacts.verifiedUrl) appear here. Datasets without it carry no contacts.
   */
  contacts?: ContactSpec;
  /**
   * Permits: columns that hold the project value the city published, tried in order (lib/signals/permit-value.ts parseMoney: the first
   * plausible amount wins). Stored as data.jobValue (a number). Without it the money columns of summaryFields are used.
   */
  valueFields?: string[];
  /**
   * Permits: the column that holds the permit's status. Read by lib/signals/stage.ts permitStageOf into one of five fixed stage codes
   * (the status text itself is never stored). Only datasets whose code or fixture shows such a column carry it; see the list in
   * lib/signals/stage-sources.ts.
   */
  statusField?: string;
  /**
   * Permits: a second, capped read for permits whose STATUS changed lately (PLAN-2.0 2.1). The main query filters on the issue date, so
   * a permit that reaches final inspection months after it was issued would never be read again. This one filters on `dateField`:
   * the portal's status date where the dataset has one, else the Socrata system column ':updated_at' (a row-update time; the query then
   * also requires ':created_at' before the window, so a re-published or newly added row never counts). Rows must also show a final-ish
   * status (lib/signals/stage.ts STAGE_STATUS_FRAGMENTS). One page, the last STAGE_QUERY_DAYS days, only while migration 0025 is applied.
   * Only for datasets with a statusField. None of these date columns is in this repo's fixtures: a wrong name makes the portal answer an error, which the adapter logs and ignores (the main query is untouched).
   */
  stageQuery?: { dateField: string };
  /**
   * Round 19 coverage. The column the $where window and $order use when `dateField` cannot be compared as a date (Dallas issued_date is
   * TEXT in MM/DD/YY form, so `issued_date > '2026-10-21'` compares strings). A Socrata system column (':updated_at') is a real UTC
   * timestamp. The record's own date is still read from `dateField`, in code (dateFormat), and rows older than maxRecordAgeDays are dropped.
   */
  queryDateField?: string;
  /** 'mdy': `dateField` holds text such as "11/16/26" or "11/16/2026" (local day). ISO values are still read as before. */
  dateFormat?: 'mdy';
  /** With queryDateField: a row whose own record date is older than this many days is dropped (an old permit touched again is not news). */
  maxRecordAgeDays?: number;
  /**
   * No coordinates in the feed: place the row at its ZIP's centroid (lib/geo lookupZip, same state only, and within `maxMi` of `near`,
   * review P3-H), flagged approxLocation.
   */
  zipCentroid?: { near: { lat: number; lon: number }; maxMi: number };
  /**
   * Round 33 (business licences, switch HOLLER_BUSINESS_TAG_FIX_ENABLED): the dataset lists businesses a city licenses wherever they are
   * (Los Angeles rows carry ZIPs in Gilroy and Las Vegas; NYC rows carry out-of-state addresses). With the switch on, a row whose own
   * coordinates or ZIP lie farther than `maxMi` from `near` (or whose ZIP is in another state) is dropped, not placed in the city. A row with
   * no believable point is placed at its in-area ZIP's centroid (flagged approximate) or gets no point: never at `fallbackCenter`.
   */
  areaGuard?: {
    near: { lat: number; lon: number };
    maxMi: number;
    /** The source's state as a lat/lon box: a point outside it, or whose longitude equals its latitude, is no point (lib/signals/mapping/business.ts trustedPoint). */
    box?: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  };
  /**
   * 311 only (round 20, NYC 311 call path; review P1-1). A 311 summary carries no street address, because most requests are about a street
   * or one apartment, and a resident made the request. When `when` says the request is about a WHOLE BUILDING, the building's BLOCK (New York
   * rule, nyc-address.ts nycBlockAddress, never a house number or a unit) is stored as a PRIVATE site contact (holler_signal_contacts), shown
   * only to a member with access. It never enters the title, summary or data, which public pages print. The exact address would be given to
   * members only for a building with 3 or more residential units, and no feed read here carries a unit count, so it is never given.
   */
  buildingAddress?: { fields: string[]; when: (get: (field: string) => string) => boolean };
  /**
   * Round 20 (review P3-3): the classifier text built from the row instead of joining textFields (textFields are still the columns asked
   * for). Montgomery reads its condition "Inoperable" only with a vehicle item, so a water heater or a door never gets towing tags.
   */
  textOf?: (get: (field: string) => string) => string;
  /**
   * Round 20 (VIOL review P3-2, and NEXT): extra category rules for this dataset only, applied after the subtype's rules (socrata.ts
   * categorize; also read by the ArcGIS adapter). NYC HPD order wording; a liquor licence layer that is all restaurants.
   */
  extraRules?: CategoryRule[];
  /**
   * NYC HPD only (lib/signals/hpd-orders.ts): read the row's `class` column and its order text once, at parse time, into the fixed code
   * data.hpd (and, for a heat or hot water order, the keyed building ref data.bref). Neither the class nor the order text is printed.
   */
  hpdOrders?: true;
  /** Round 20: 'nyc' reads the address columns by the New York rule (nyc-address.ts nycBlockAddress) instead of the shared one. */
  addressRule?: 'nyc';
  /** Round 19 coverage (review P1-B): the address is stored only as lib/contacts cleanAddress keeps it, else not at all. */
  strictAddress?: boolean;
  /**
   * Round 20 (NEXT), business rows only: the business PREMISES address is printed in the public summary (owner decision: a business
   * premises is a place to go). The rule is this spec, run apart from `contacts` (switching the private contact spec off changes nothing
   * public): its site address is printed only when its business name passes the licence name rule (lib/contacts trade-name.ts
   * cleanBusinessName through extractContacts, with homeFields and ownerNameFields), the site has onlyWithOrganisation, and the address
   * passes lib/contacts cleanAddress. A home business under a person's name, or a home-based activity, prints no address at all. Without
   * this field a business row never carries a street address (unchanged).
   */
  premises?: ContactSpec;
  /** Review fix P2-2: the premises address is printed only when this also says so (a commercial-premises NAICS class); absent: always. */
  premisesWhen?: (get: (field: string) => string) => boolean;
  /** Review fix P2-3: a trailing quadrant (NW, NE, SW, SE) of the address is kept (Washington DC: without it one address is four places). */
  keepQuadrant?: boolean;
  /** Round 20 (NEXT), 311 only: the block-level site rule (lib/signals/site-311.ts). A private site contact at block level, never public. */
  site311?: Site311Rule;
  /**
   * Round 20 (NEXT), permit rows only: the feed lists CERTIFICATES OF OCCUPANCY. Each row gets the permit stage 'certificate_of_occupancy'
   * (lib/signals/stage.ts, the stage the reviewed rule 'stage-finished-downstream' reads), the occupancy trades (OCCUPANCY_TRADES) and the
   * title "Certificate of occupancy in <city>: <building type>" from `typeFields` (fixed-safe printing: printableValues + scrubText). No
   * applicant, owner or permittee column is ever named.
   */
  occupancy?: { typeFields: string[]; /** Review fix P2-3: no building-type column (New York): every row is treated as residential. */ unknownType?: boolean };
  /**
   * Round 20 (NEXT): a row is dropped before ANYTHING is built from it (title, id, contacts, sample) unless this says keep. Used for the
   * Texas feeds: organisation type must be a company form (sole proprietors are never stored) and the NAICS code a storefront sector. Reads
   * only the columns it names; fails closed on a blank or unknown value.
   */
  keepRow?: (get: (field: string) => string) => boolean;
  /**
   * Round 20 (NEXT): the external id is a KEYED hash of the id columns (review fix P2-1: HMAC-SHA256 with a server secret,
   * lib/signals/id-key.ts), never their raw value. For ids that embed a taxpayer number (Texas Comptroller). Without the secret the adapter
   * sends no request.
   */
  hashId?: boolean;
  /**
   * Review fix P1-1: the columns `keepRow` reads. They are asked for in $select (and listed by the probe), so the keep rule sees them.
   */
  keepFields?: string[];
  /**
   * Review fix P1-2: send the column allow-list ($select, socrataSelectColumns) on EVERY request, whatever `schemaUnverified` says, so
   * promotion (removing schemaUnverified) never switches the source to select-all. Set on every round 20 NEXT Socrata dataset: a portal
   * column this config does not read (Texas taxpayer name and address, the TABC owner, applicant or owner columns) is never requested.
   */
  selectOnly?: boolean;
  /**
   * Round 20 (NEXT), with naicsField: the classifier text also gets the NAICS sector words (NAICS_SECTORS, "Food service and lodging"), so a
   * code-only feed can be told food from retail. Off for the existing feeds (San Francisco is unchanged).
   */
  naicsText?: boolean;
  /** Round 20 (NEXT): the source label, when "<city> open data: <subtype words>" would misname it (lib/signals/source-meta.ts; Spanish in source-label-i18n.ts). */
  label?: string;
  /**
   * Round 19 coverage: the column names were NOT read from the portal (research tags [3P] or [A]). The adapter then reports a source
   * whose rows match none of the expected id or date columns as "schema mismatch: expected <col>" (an error the sources report shows).
   */
  schemaUnverified?: boolean;
}

// --- Category rules ---------------------------------------------------------------------------

/**
 * Column names that can hold a person's name (owner, applicant, DBA, requestor, host...). Business, violation and event-permit
 * datasets must never read one of these into a title, summary, address or classifier text, because the output is stored and shown
 * publicly. Enforced by tests/signals/adapters/privacy.test.ts. `NAME_COLUMN_OK` lists place or type columns that merely end in "name".
 */
export const NAME_LIKE_COLUMN =
  /(dba|owner|applicant|contact|licensee|requestor|requester|inspector|complainant|legal|business_name|ownership|permittee|contractor|host|organization|trade_name|first_name|last_name|full_name|restaurant_name|(^|_)name$)/i;
// street_name: a street, not a person (round 20 VIOL, NYC rodent inspections; still cut to block level by publicAddress).
export const NAME_COLUMN_OK = ['park_facility_name', 'street_name'];
/** Subtypes whose records can describe a private individual (sole proprietors, home addresses, private hosts). */
export const PERSON_RISK_SUBTYPES: SocrataSubtype[] = ['business', 'violation', 'event-permit'];

const NEW_HOME_NOUN = '(?:single.?fam\\w*|multi.?family|dwellings?|residences?|res\\.|townhomes?|townhouses?|apartments?|condo\\w*|duplex|triplex|fourplex|sfr|sfd)';
const NEW_HOME_ACCESSORY =
  '(?:garage|barn|shed|accessory|carport|pool|greenhouse|stable|coop|poultry|chicken|livestock|agricultur\\w*|farm|gazebo|pergola|solar|pv)';
/**
 * New residential construction. Positive: "new" or "erect", then at most 5 plain words, then a residential noun (single family, dwelling,
 * residence, "res.", duplex, sfr, sfd and so on), all inside one field; or "new home", "new house", "new residential" back to back.
 * Negative: the row is an accessory or farm structure only when the accessory noun is the head noun after "new" or "erect" with no
 * residential noun in between ("New single story detached 3 car garage", "New residential solar PV system"). A house that merely has a
 * garage or carport ("New construction of a 2-story single family residence with attached garage") still counts. Checked against 19 live
 * Austin new residential permits (verify round 2 P2-4: the earlier "garage anywhere" exclusion dropped 8 of the 10 houses it should keep).
 * Exported for tests and for lib/signals/capabilities.ts (which reads the rule table).
 */
export const NEW_HOME_RE = new RegExp(
  `^(?![\\s\\S]*?(?:\\b(?:new|erect)\\b(?:\\s+(?!${NEW_HOME_NOUN})[\\w/.-]+){0,5}?\\s+(?:detached\\s+)?${NEW_HOME_ACCESSORY}\\b|\\bnew\\s+residential\\s+${NEW_HOME_ACCESSORY}\\b))` +
    `[\\s\\S]*?(?:\\b(?:new|erect)\\b(?:\\s+[\\w/.\\-\\[\\]]+){0,5}?\\s+${NEW_HOME_NOUN}(?![\\w])|\\bnew\\s+(?:home|house|residential)\\b)`,
  'i',
);

/** NAICS two-digit sectors (the public Census Bureau list), shortened for a title. Codes 31 to 33, 44 to 45 and 48 to 49 are single sectors. */
export const NAICS_SECTORS: Record<string, string> = {
  '11': 'Farming and fishing',
  '21': 'Mining and oil and gas',
  '22': 'Utilities',
  '23': 'Construction',
  '31': 'Manufacturing',
  '32': 'Manufacturing',
  '33': 'Manufacturing',
  '42': 'Wholesale trade',
  '44': 'Retail',
  '45': 'Retail',
  '48': 'Transportation and warehousing',
  '49': 'Transportation and warehousing',
  '51': 'Information and media',
  '52': 'Finance and insurance',
  '53': 'Real estate and rental',
  '54': 'Professional, scientific and technical services',
  '55': 'Company management',
  '56': 'Administrative and support services',
  '61': 'Education',
  '62': 'Health care and social assistance',
  '71': 'Arts, entertainment and recreation',
  '72': 'Food service and lodging',
  '81': 'Other services',
  '92': 'Public administration',
};

/**
 * What permits can be tagged with, for lib/signals/capabilities.ts (claims) only. Since round 7 the permit parsers do NOT apply these
 * rules: trades and the title label come from one classification in lib/signals/mapping/permit.ts (PERMIT_KINDS). This table mirrors
 * that one; tests/match/permit-mapping.test.ts fails when the two name different trades.
 * A generic building, remodel or new construction permit is general-contractor only (it no longer fans out to landscaping or cleaning).
 */
export const PERMIT_RULES: CategoryRule[] = [
  { re: /\bre-?roof|\broof|\bshingle/i, add: ['roofing'] },
  { re: /\bpools?\b|\bspa\b|swimming/i, add: ['pool-spa'] },
  { re: /\bsolar|photovoltaic|\bpv\b/i, add: ['solar'] },
  { re: /\bhvac|mechanical|furnace|air.?condition|\ba\/c\b|heat pump|ductwork|\bboiler|\bheating\b/i, add: ['hvac'] },
  { re: /\bplumb|water heater|\bsewer|backflow|gas line/i, add: ['plumbing'] },
  { re: /\belectric|\bwiring|\bpanel upgrade|service upgrade|ev charger|generator/i, add: ['electrical'] },
  { re: /\bdemolition|\bdemo\b|wrecking|\braze\b/i, add: ['junk-removal'] },
  { re: /new (construction|single|residential|building|home|dwelling|house|multi|commercial)|\bremodel|\brenovat|\baddition/i, add: ['general-contractor'] },
  // A new home gets sold and then moved into: new RESIDENTIAL construction is a lead for agents and movers.
  // The words "new" and a residential noun must sit close together inside one field (no "|" between them), so a furnace "for home" or a
  // class label ("New | Residential") never counts. Agricultural and accessory structures never count, wherever the word appears
  // ("New single story Chicken Barn accessory building" and "New single story detached 3 car garage" are live Austin rows, verify.md P2-8).
  { re: NEW_HOME_RE, add: ['real-estate', 'moving'] },
  // Trades added in round 2.
  { re: /\bfenc(e|es|ing)\b|\bfendrive\b/i, add: ['fencing'] },
  { re: /\bdriveways?\b|\bconcrete\b|\bpaving\b|\bpavers?\b|\bsidewalks?\b|\basphalt\b|\bflatwork\b|\bfendrive\b/i, add: ['concrete-paving'] },
  { re: /\bwindows?\b|\bdoors?\b/i, add: ['windows-doors'] },
  { re: /\bsiding\b|\bgutters?\b|\bdownspouts?\b|\bsoffits?\b|\bfascia\b/i, add: ['siding-gutters'] },
  // "floor" alone is in most commercial descriptions ("6th floor office"), so only flooring work phrases count.
  { re: /\bflooring\b|\bhardwood\b|\bfloor (replacement|installation|covering|refinish)|\b(replace|install|new) floors?\b/i, add: ['flooring'] },
  { re: /\bsigns?\b|\bsignage\b/i, add: ['signs-printing'] },
  // Round 7: named in the permit classification table.
  { re: /\btrees?\b|\barborist\b|\bstumps?\b/i, add: ['tree-service'] },
  { re: /\bretaining\s+walls?\b|\blandscap|\birrigation\b|\bhardscap/i, add: ['landscaping'] },
  { re: /\bpainting\b|\brepaint/i, add: ['painting'] },
  { re: /\bfire\s*(damage|repair|restoration)\b|\b(water|flood|storm|smoke)\s*damage\b|\bmold\b|\brestoration\b/i, add: ['restoration'] },
];

export const CIVIC_RULES: CategoryRule[] = [
  { re: /\brodent|\brats?\b|\bmice\b|\bmouse\b|vermin|infestation|roach|bed ?bug/i, add: ['pest-control'] },
  { re: /\btrees?\b|\blimbs?\b|\bstump/i, add: ['tree-service'] },
  { re: /graffiti/i, add: ['painting', 'cleaning'] },
  {
    re: /illegal dump|\billdump\b|\bdumping|bulk(y)? (item|trash|pick)|\bbulky\b|\bjunk|\bdebris|abandoned (furniture|mattress)/i,
    add: ['junk-removal'],
  },
  { re: /\bweeds?\b|\bovergrown|\b(high|tall) grass|\bvacant lot/i, add: ['lawn-care', 'landscaping'] },
  { re: /\bproperty violation|\bhealthy homes|\bbldgmaint\b|\bbuilding maint|\bvacant (building|house|structure)/i, add: ['general-contractor', 'handyman'] },
  { re: /no heat|\bheat\b|heating|\bboiler|hot water/i, add: ['hvac', 'plumbing'], severity: 2 },
  { re: /\bsewer|water (main|leak)|\bhydrant|\bflood/i, add: ['plumbing'] },
  { re: /\bmold\b/i, add: ['restoration'] },
];

/** Code and building enforcement. Text is the violation type or description only (never inspector comments or owner fields). */
export const VIOLATION_RULES: CategoryRule[] = [
  { re: /\bweeds?\b|\bovergrown|\b(high|tall) grass|\bgrass\b|\bvegetation|\bbrush\b/i, add: ['lawn-care', 'landscaping'] },
  { re: /property abatement/i, add: ['junk-removal', 'lawn-care', 'landscaping'] },
  { re: /\btrash|\brubbish|\bgarbage|\bdebris|\bjunk|\bdump|\bbulk|\blitter|\bwaste\b|\btires?\b/i, add: ['junk-removal'] },
  { re: /\binoperable|\babandoned vehicle|\bjunk vehicle/i, add: ['towing', 'junk-removal'] },
  { re: /\brodent|\brats?\b|\bmice\b|\bvermin|\binfest|\broach|\bbed ?bug|\bpests?\b/i, add: ['pest-control'] },
  { re: /\broof|\bshingle/i, add: ['roofing', 'general-contractor'] },
  { re: /\bsiding\b|\bgutters?\b|\bsoffits?\b|\bfascia\b/i, add: ['siding-gutters', 'general-contractor'] },
  {
    re: /exterior wall|\bfacade|\bmasonry|\bbrick\b|\bstucco|\bfoundation|\bporch|\bstair|\bdeck\b|\bbalcon|\bstructur|\bunsafe|\bdilapidat|\bdeteriorat|\bcollapse|\bvacant|\bboarded|\bbuilding maint|\bdemolition|without (a )?permit|\bunpermitted/i,
    add: ['general-contractor', 'handyman'],
  },
  { re: /\bunsafe|\bdangerous|\bcollapse|\bimminent/i, add: [], severity: 2 },
  { re: /\bfenc(e|es|ing)\b/i, add: ['fencing'] },
  { re: /\bwindows?\b|\bdoors?\b/i, add: ['windows-doors', 'handyman'] },
  { re: /\bpaint|\bpeeling|\bgraffiti/i, add: ['painting'] },
  { re: /\bplumb|\bsewer|\bwater\s+heater/i, add: ['plumbing'] },
  // A roof leak is roof work, however it is worded ("leaking roof", "leak in roof", "roof/ceiling leak"): a leak counts for plumbing
  // only when the text names no roof, or names a pipe or fixture too (round 7).
  {
    re: /\bleak/i,
    add: ['plumbing'],
    unless: /^(?![\s\S]*(?:\bpipes?\b|\bpiping\b|\bplumb|\bsewer|\btoilet|\bfaucet|\bsink\b|\bwater\s+(?:heater|lines?|mains?|supply|service)\b|\bdrain\s?(?:pipe|line)))[\s\S]*\broof/i,
  },
  { re: /\belectric|\bwiring|\bsmoke detector/i, add: ['electrical'] },
  { re: /\bheat\b|\bheating|\bfurnace|\bboiler|\bhvac|\bair.?condition/i, add: ['hvac'] },
  { re: /\bmold\b|\bwater damage|\bfire damage|\bflood/i, add: ['restoration'] },
  { re: /\bdriveway|\bsidewalk|\bpavement|\bconcrete|\bparking lot|\basphalt/i, add: ['concrete-paving'] },
  { re: /\bfloors?\b/i, add: ['flooring'] },
  { re: /\btrees?\b|\blimbs?\b|\bstump/i, add: ['tree-service'] },
  { re: /\bpools?\b|\bswimming/i, add: ['pool-spa'] },
];

/**
 * A new business needs signs, books, insurance, commercial cleaning, security and keys/lock hardware for the new space.
 * Food businesses also need pest control and HVAC, unless they are mobile (a food truck, a cart, a peddler has no building).
 * Round 15 quality gate: house cleaning (`cleaning`) is NOT tagged here any more. 10 of 10 graded house-cleaning cards were licences (a
 * raffle, an electronics store, a toner factory) a house cleaner does not serve. Commercial cleaning stays. Only the license type and activity are ever classified or stored,
 * never a business or owner name (see NAME_COLUMN in tests/signals/business-privacy.test.ts).
 */
export const BUSINESS_RULES: CategoryRule[] = [
  { re: /./, add: ['signs-printing', 'business-services', 'insurance', 'janitorial-commercial', 'security', 'locksmith'] },
  {
    re: /restau|\bcafe\b|coffee|bakery|\bpizza|\btaco|\bgrill\b|kitchen|\bfood\b|\bdeli\b|\bbbq\b|barbecue|\bbar\b|tavern|brew|sushi|diner|eatery|bistro|burger|retail food|\bliquor|catering/i,
    add: ['pest-control', 'hvac'],
    unless: /mobile food|food truck|peddl|\bcarts?\b|vending/i,
  },
];

/** A permitted event needs food, event services and security. House cleaning is not tagged (quality gate: a street event is not a home to clean). */
export const EVENT_RULES: CategoryRule[] = [
  { re: /./, add: ['food-truck', 'catering', 'event-services', 'security'] },
];

/** Applied to every row that passed the dataset's failure test. */
export const INSPECTION_RULES: CategoryRule[] = [
  // A failed restaurant inspection is commercial cleaning, not house cleaning (quality gate pattern 1).
  { re: /./, add: ['pest-control', 'janitorial-commercial'], severity: 2 },
];

export const RULES_BY_SUBTYPE: Record<SocrataSubtype, CategoryRule[]> = {
  permit: PERMIT_RULES,
  '311': CIVIC_RULES,
  inspection: INSPECTION_RULES,
  business: BUSINESS_RULES,
  violation: VIOLATION_RULES,
  'event-permit': EVENT_RULES,
};

/** Keywords for the server-side upper(type) like '%X%' narrowing of 311 feeds (re-checked client side). */
export const CIVIC_TYPE_KEYWORDS = [
  'RODENT', 'RAT', 'MICE', 'VERMIN', 'PEST', 'TREE', 'GRAFFITI', 'DUMP', 'JUNK', 'DEBRIS', 'HEAT', 'SEWER', 'MOLD', 'BULK',
  'PROPERTY VIOL', 'HEALTHY HOMES', 'BLDG', 'WEED', 'OVERGROWN', 'VACANT',
];

// --- Failure rules for inspections -------------------------------------------------------------

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

const chicagoFail = (r: Record<string, unknown>) => str(r.results).toLowerCase().startsWith('fail');
// NYC DOHMH: one row per violation. Grade-C territory is a score of 28+; critical violations only.
const nycFail = (r: Record<string, unknown>) =>
  str(r.critical_flag).toLowerCase() === 'critical' && Number(r.score) >= 28;
const austinFail = (r: Record<string, unknown>) => Number(r.score) < 70;

const D = (domain: string, id: string) => `https://${domain}/api/views/${id}.json`;

/** NYC 311: a request about a whole building (round 20 call path). Exported for tests. */
export function isWholeBuildingNyc311(complaintType: string, descriptor: string): boolean {
  const t = complaintType.trim().toUpperCase();
  const d = descriptor.trim().toUpperCase();
  return (t === 'HEAT/HOT WATER' && d === 'ENTIRE BUILDING') || t === 'NON-RESIDENTIAL HEAT';
}

// --- Inspection summary vocabularies (round 5 FIX-E) ---------------------------------------------------------------------------
// Known values of each portal's categorical columns, from the portals' public field documentation (assumed, not re-read live). A value
// not on the list is dropped from the public summary, so a list that is too short loses a word, never leaks one.

export const CHICAGO_FACILITY_TYPES = [
  'Restaurant', 'Grocery Store', 'School', 'Bakery', "Children's Services Facility", 'Daycare (2 - 6 Years)', 'Daycare (Under 2 Years)',
  'Daycare Above and Under 2 Years', 'Daycare Combo 1586', 'Long Term Care', 'Hospital', 'Catering', 'Mobile Food Dispenser',
  'Mobile Food Preparer', 'Liquor', 'Golden Diner', 'Shared Kitchen', 'Shared Kitchen User (Long Term)', 'Shared Kitchen User (Short Term)',
  'Wholesale', 'Coffee Shop', 'Banquet Hall', 'Tavern', 'Shelter', 'Gas Station', 'Convenience Store', 'Ice Cream Shop', 'Kiosk',
  'Cafeteria', 'Bar', 'Special Event', 'Commissary',
] as const;
export const CHICAGO_RESULTS = ['Fail', 'Pass', 'Pass w/ Conditions', 'Out of Business', 'No Entry', 'Not Ready', 'Business Not Located'] as const;
export const CHICAGO_INSPECTION_TYPES = [
  'Canvass', 'Canvass Re-Inspection', 'Complaint', 'Complaint Re-Inspection', 'Complaint-Fire', 'Complaint-Fire Re-inspection', 'License',
  'License Re-Inspection', 'License-Task Force', 'Short Form Complaint', 'Short Form Fire-Complaint', 'Suspected Food Poisoning',
  'Suspected Food Poisoning Re-inspection', 'Consultation', 'Tag Removal', 'Recent Inspection', 'Non-Inspection', 'Task Force Liquor 1475',
  'Special Events (Festivals)', 'Out of Business',
] as const;
export const AUSTIN_PROCESS_DESCRIPTIONS = [
  'Routine Inspection', '1st Follow Up to Routine of 50 - 69', '2nd Follow Up to Routine of 50 - 69', '3rd Follow Up to Routine of 50 - 69',
  'Follow Up to 0 - 49', 'Complaint Inspection', 'Emergency Response Inspection', 'Pre-Opening Inspection', 'Reinspection',
] as const;

// --- Contacts (round 5) ------------------------------------------------------------------------
// Column names below were read on 2026-11-17 with WebFetch from each dataset's metadata (https://<domain>/api/views/<id>.json).
// Only these five datasets could be fetched in that session; the others carry no contacts until their columns are read the same way.

/**
 * Chicago Building Permits (ydr8-5enu): 15 pairs of contact_N_type / contact_N_name with contact_N_city, _state, _zipcode (no street,
 * no phone). Type vocabulary from a live group-by of contact_1_type on 2026-11-17: ELECTRICAL CONTRACTOR, CONTRACTOR-GENERAL CONTRACTOR,
 * OWNER AS GENERAL CONTRACTOR, SELF CERT ARCHITECT, ARCHITECT, MASONRY CONTRACTOR, STRUCTURAL ENGINEER, EXPEDITOR, OWNER, TENANT,
 * APPLICANT, BUILDING OWNER, OWNER OCCUPIED ... Only contractor, mason, architect and engineer types are read, never one that says
 * owner, applicant, tenant or expediter, and the name must still pass cleanOrgName.
 */
const CHICAGO_PERMIT_PAIRS = Array.from({ length: 15 }, (_, i) => ({
  typeField: `contact_${i + 1}_type`,
  nameField: `contact_${i + 1}_name`,
  cityField: `contact_${i + 1}_city`,
  stateField: `contact_${i + 1}_state`,
  zipField: `contact_${i + 1}_zipcode`,
}));
export const CHICAGO_CONTRACTOR_TYPE = /CONTRACT|ARCHITECT|ENGINEER|\bMASON\b|SIGN INSTALLER|DESIGN PROFESSIONAL/i;
export const CHICAGO_REJECT_TYPE = /OWNER|APPLICANT|TENANT|EXPEDIT|OCCUP|RESIDEN|PRIMARY|CONSCNT/i;

/**
 * ROUND 15 (PLAN-2.0 1.2, 1.3). Permit contacts and project value for the other permit feeds.
 *
 * Sourcing label per spec (fieldStatus):
 *  - sourced: every column was read from a page fetched in the round 15 session (named in the comment) or from an earlier round's
 *    verified column list.
 *  - assumed: the contractor columns are candidates (the dataset's metadata endpoint could not be fetched from the build shell, and
 *    the portal pages render their columns with JavaScript). A Socrata row simply lacks a column that does not exist, so a wrong
 *    candidate gives no value and never an error. scripts/check-contact-columns.ts (run by the owner, needs network) reads each portal's
 *    column list and prints which candidates exist.
 * The owner of a property, a homeowner's phone and an applicant's personal name are never named in any spec. A person named in a
 * contractor column is dropped by the organisation classifier (lib/contacts/org.ts), not by a list here.
 */
export const CONTACT_SPECS: Record<string, ContactSpec> = {
  'socrata-chicago-permits': {
    verifiedUrl: 'https://data.cityofchicago.org/api/views/ydr8-5enu.json',
    checkedOn: '2026-11-17',
    site: { addressFields: ['street_number', 'street_direction', 'street_name'] },
    typedContractors: { pairs: CHICAGO_PERMIT_PAIRS, acceptType: CHICAGO_CONTRACTOR_TYPE, rejectType: CHICAGO_REJECT_TYPE },
  },
  // Austin Issued Construction Permits (3syk-w9eu). contractor_company_name ("Company name of the primary contractor"), contractor_phone,
  // contractor_address1/2, contractor_city, contractor_zip. contractor_full_name, applicant_* and permit_location are never read.
  'socrata-austin-permits': {
    verifiedUrl: 'https://data.austintexas.gov/api/views/3syk-w9eu.json',
    checkedOn: '2026-11-17',
    site: { addressFields: ['original_address1'], cityField: 'original_city', stateField: 'original_state', zipField: 'original_zip' },
    orgs: [
      {
        role: 'contractor',
        nameFields: ['contractor_company_name'],
        addressFields: ['contractor_address1', 'contractor_address2'],
        cityField: 'contractor_city',
        zipField: 'contractor_zip',
        phoneField: 'contractor_phone',
      },
    ],
  },
  // ---- Round 15 permit feeds ----
  // NYC DOB NOW Build Approved Permits (rbx6-tga4). The permittee is the licence holder who pulled the permit; the business name column
  // is the contractor company. permittee_s_license_type was read from the portal's column list in round 5 (it is in textFields above);
  // the business name and licence number columns are assumed from the same `permittee_s_` naming, and from the dataset's published
  // field list as mirrored by a third party (apify.com/jserle/nyc-dob-permits-feed, fetched 2026-11-21: permitteeBusinessName,
  // permitteeLicenseNumber, ownerBusinessName). NO phone column exists on the permittee. The owner columns (owner_s_business_name is the
  // building owner, the buyer of the work, and "Not Applicable" for individuals) are never read: a permit's contractor is the only role
  // the outreach block shows for a permit (lib/outreach/plan.ts).
  'socrata-nyc-permits': {
    verifiedUrl: 'https://data.cityofnewyork.us/api/views/rbx6-tga4.json',
    checkedOn: '2026-11-21',
    fieldStatus: 'assumed',
    assumedFields: ['permittee_s_business_name'],
    site: { addressFields: ['house_no', 'street_name'], zipField: 'zip_code' },
    // Review HSK G-P1-2: DOB NOW licences belong to individual licensees (they resolve to a named person), so the licence number is NOT read.
    orgs: [{ role: 'contractor', nameFields: ['permittee_s_business_name'] }],
  },
  // Orlando Permit Applications (ryhf-m453). The repo's earlier note says the dataset has contractor columns; their names could not be
  // read. A sibling Orlando dataset (Right of Way permits, 6sbc-v4b9, fetched 2026-11-21) names its contractor column `contractor`
  // with values shaped "FIRST LAST (COMPANY INC)" and keeps `primary_contact_phone` for the applicant contact, so the candidates cover
  // those shapes. The company part of "PERSON (COMPANY)" is kept and the person part dropped by cleanOrgName (R8).
  'socrata-orlando-permits': {
    verifiedUrl: 'https://data.cityoforlando.net/api/views/ryhf-m453.json',
    checkedOn: '2026-11-21',
    fieldStatus: 'assumed',
    assumedFields: ['contractor_company_name', 'contractor_name', 'contractor', 'contractor_phone_number', 'contractor_phone'],
    site: { addressFields: ['permit_address'] },
    orgs: [
      {
        role: 'contractor',
        nameFields: ['contractor_company_name', 'contractor_name', 'contractor'],
        phoneFields: ['contractor_phone_number', 'contractor_phone'],
      },
    ],
  },
  // Seattle Building Permits (76t5-zqzr). contractorcompanyname, estprojectcost, originaladdress1/city/state/zip: seen as raw column
  // names in a third-party mirror's example record (fetched 2026-11-21) and, for estprojectcost, originaladdress1 and originalzip, already
  // in this file from round 2. The mirror's normalized `contractors` array also names a phone and licence per contractor, but their raw
  // column names were not shown, so none is read.
  'socrata-seattle-permits': {
    verifiedUrl: 'https://data.seattle.gov/api/views/76t5-zqzr.json',
    checkedOn: '2026-11-21',
    fieldStatus: 'sourced',
    site: { addressFields: ['originaladdress1'], cityField: 'originalcity', stateField: 'originalstate', zipField: 'originalzip' },
    orgs: [{ role: 'contractor', nameFields: ['contractorcompanyname'] }],
  },
  // Dallas Building Permits (e7gq-4sah), read 2026-11-21 from https://www.dallasopendata.com/resource/e7gq-4sah.csv: columns permit_number,
  // permit_type, issued_date, mapsco, contractor, value, area, work_description, land_use, street_address, zip_code. `contractor` is ONE
  // string, "COMPANY STREET, CITY, ST ZIP (phone)" (runTogether). The rows seen were issued in January 2018 and issued_date is text
  // (MM/DD/YY), which is why the dataset stays disabled; the spec is ready for a current Dallas permit feed with the same columns.
  'socrata-dallas-permits': {
    verifiedUrl: 'https://www.dallasopendata.com/resource/e7gq-4sah.csv',
    checkedOn: '2026-11-21',
    fieldStatus: 'sourced',
    site: { addressFields: ['street_address'], zipField: 'zip_code' },
    orgs: [{ role: 'contractor', nameFields: ['contractor'], runTogether: true }],
  },
  // New Orleans Permits (rcm3-fn58) and Baton Rouge Building Permits (7fq7-8j7r): contractor column names could not be read; candidates only.
  'socrata-nola-permits': {
    verifiedUrl: 'https://data.nola.gov/api/views/rcm3-fn58.json',
    checkedOn: '2026-11-21',
    fieldStatus: 'assumed',
    assumedFields: ['contractors', 'contractor', 'contractor_name'],
    site: { addressFields: ['address'] },
    orgs: [{ role: 'contractor', nameFields: ['contractors', 'contractor', 'contractor_name'] }],
  },
  'socrata-batonrouge-permits': {
    verifiedUrl: 'https://data.brla.gov/api/views/7fq7-8j7r.json',
    checkedOn: '2026-11-21',
    fieldStatus: 'assumed',
    assumedFields: ['contractor', 'contractorname', 'contractor_name', 'contractorcompany'],
    site: { addressFields: ['streetaddress'], zipField: 'zip' },
    orgs: [{ role: 'contractor', nameFields: ['contractor', 'contractorname', 'contractor_name', 'contractorcompany'] }],
  },
  // Site address only (no contractor column is known for these feeds). Buffalo publishes the street name with the house number in
  // one column (stname, "216 WOODBRIDGE"); Cincinnati's `location` is a text address.
  'socrata-buffalo-permits': {
    verifiedUrl: 'https://data.buffalony.gov/api/views/9p2d-f3yt.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['stname'], zipField: 'zip' },
  },
  'socrata-sf-permits': {
    verifiedUrl: 'https://data.sf.gov/api/views/i98e-djp9.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['street_number', 'street_name', 'street_suffix'], zipField: 'zipcode' },
  },
  'socrata-la-permits': {
    verifiedUrl: 'https://data.lacity.org/api/views/pi9x-tg5x.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['primary_address'], zipField: 'zip_code' },
  },
  'socrata-cambridge-permits': {
    verifiedUrl: 'https://data.cambridgema.gov/api/views/3wsm-e5jx.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['full_address'] },
  },
  'socrata-norfolk-permits': {
    verifiedUrl: 'https://data.norfolk.gov/api/views/fahm-yuh4.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['address'] },
  },
  'socrata-montgomery-permits': {
    verifiedUrl: 'https://data.montgomerycountymd.gov/api/views/m88u-pqki.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['stno', 'predir', 'stname', 'suffix', 'postdir'], zipField: 'zip' },
  },
  'socrata-cincinnati-permits': {
    verifiedUrl: 'https://data.cincinnati-oh.gov/api/views/thvx-5mem.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'sourced',
    site: { addressFields: ['location'] },
  },
  // Chicago Food Inspections (4ijn-s7e5): dba_name ("Doing Business As"), address, city, state, zip. No phone column.
  'socrata-chicago-inspections': {
    verifiedUrl: 'https://data.cityofchicago.org/api/views/4ijn-s7e5.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['dba_name'], homeFields: ['facility_type'], storefront: true }],
    site: { addressFields: ['address'], cityField: 'city', stateField: 'state', zipField: 'zip', onlyWithOrganisation: true },
  },
  // Austin Food Establishment Inspection Scores (ecmv-9xxi): restaurant_name, address, zip_code. No phone column.
  'socrata-austin-inspections': {
    verifiedUrl: 'https://data.austintexas.gov/api/views/ecmv-9xxi.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['restaurant_name'], storefront: true }],
    site: { addressFields: ['address'], zipField: 'zip_code', onlyWithOrganisation: true },
  },
  // ---- Round 18 (NAMES): business-licence contacts on every enabled business-licence source ----
  // The business named on a new licence is the prospect, so it is the contact. Each name goes through the LICENCE rule (role 'business',
  // lib/contacts/trade-name.ts cleanBusinessName, redo 1 rule 6): a legal form, or a business name with no person-name word, no
  // possessive person form, no initial and no home-based activity in the name or in the homeFields category columns. A sole proprietor's
  // own name ("Kelly Lewis", "GARRETT MAYS", "Gareth Barber") and a home daycare ("Lopez Daycare") give nothing, and
  // the site address is stored only when a name passed (a home business gives neither its name nor its home address).
  // Redo 2 (review 2, P1-C, P2-1): `ownerNameFields` names the row's owner or legal-entity column. It is read for COMPARISON ONLY (a
  // licence name that shares a word with a person named there gives nothing; a trade name with one unknown word is shown only when the
  // row names someone else, rule L3) and is never stored, logged or shown (tests/contacts/r18-fixture-sweep.test.ts). The owner's email
  // and phone are never read.
  //   feed      name columns                      owner / legal column      category columns                         status
  //   Chicago   doing_business_as_name, legal_name legal_name               license_description, business_activity   sourced from fixture
  //   LA        dba_name, business_name          business_name             primary_naics_description                sourced from fixture
  //   NYC       dba_trade_name, business_name    business_name             business_category, license_type          sourced from fixture
  //   Orlando   business_name                    business_owner_name       license_type, license_category           sourced from fixture
  //   SF        dba_name                         ownership_name            lic_code_description(s)                  sourced from fixture
  // "Sourced from fixture": the column is in tests/fixtures/socrata-<id>.json or socrata-<id>-people.json, whose header says the column
  // names were read from each portal's metadata on 2026-11-17. None was re-read live in round 18 (assumed live). Food inspections
  // (Chicago dba_name, Austin restaurant_name) have no owner column; they are establishments by kind (`storefront`). The public title,
  // summary and data do not change (tests/contacts/public-output.test.ts).
  // Los Angeles Listing of Active Businesses (6rrh-rzua): dba_name, then business_name; street_address, city, zip_code.
  'socrata-la-business': {
    verifiedUrl: 'https://data.lacity.org/api/views/6rrh-rzua.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['dba_name', 'business_name'], homeFields: ['primary_naics_description'], ownerNameFields: ['business_name'] }],
    site: { addressFields: ['street_address'], cityField: 'city', zipField: 'zip_code', onlyWithOrganisation: true },
  },
  // NYC DCWP Issued Licenses (w7w3-xahh): dba_trade_name, then business_name; address_building, address_street_name, address_zip.
  'socrata-nyc-business': {
    verifiedUrl: 'https://data.cityofnewyork.us/api/views/w7w3-xahh.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['dba_trade_name', 'business_name'], homeFields: ['business_category', 'license_type'], ownerNameFields: ['business_name'], typeField: 'license_type', rejectType: /^\s*individual\s*$/i }],
    site: { addressFields: ['address_building', 'address_street_name'], zipField: 'address_zip', onlyWithOrganisation: true },
  },
  // Orlando Business Tax Receipts (7388-4re5): business_name; business_address. business_owner_name: compared only (redo 2);
  // business_email: never read.
  'socrata-orlando-business': {
    verifiedUrl: 'https://data.cityoforlando.net/api/views/7388-4re5.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['business_name'], homeFields: ['license_type', 'license_category'], ownerNameFields: ['business_owner_name'] }],
    site: { addressFields: ['business_address'], onlyWithOrganisation: true },
  },
  // San Francisco Registered Business Locations (g8m3-pdis): dba_name only (ownership_name is the owner: compared only, redo 2);
  // full_business_address (cut after the street suffix by sanitize.ts cleanAddress), business_zip.
  'socrata-sf-business': {
    verifiedUrl: 'https://data.sf.gov/api/views/g8m3-pdis.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['dba_name'], homeFields: ['lic_code_description', 'lic_code_descriptions_list'], ownerNameFields: ['ownership_name'] }],
    site: { addressFields: ['full_business_address'], zipField: 'business_zip', onlyWithOrganisation: true },
  },
  // ---- Round 18 (NAMES): owner companies on code violations ----
  // OFF unless HOLLER_VIOLATION_OWNERS_ENABLED is on (lib/contacts/owner-switch.ts): with it off the owner column is not even read.
  // Role 'owner' reads ONE owner column through the institutional-owner rule (lib/contacts/owner-company.ts: a final legal form, a trust
  // company or a housing authority, and no person-name word anywhere; never the trade-name rule). Only the company name is kept: no phone,
  // email, address or site (extract.ts OWNER_ONLY_SUBTYPES). The column names below appear in the repo's hand-written people fixtures
  // (tests/fixtures/socrata-chicago-violations-people.json `property_owner`, socrata-austin-violations-people.json `owner_name`; the
  // fixture header says column names were read from portal metadata on 2026-11-17). They were NOT re-read live in round 18, so they are
  // labelled assumed: a Socrata column that does not exist is simply absent from the row and gives no contact, never an error.
  'socrata-chicago-violations': {
    verifiedUrl: 'https://data.cityofchicago.org/api/views/22u3-xenr.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'assumed',
    assumedFields: ['property_owner'],
    orgs: [{ role: 'owner', nameFields: ['property_owner'] }],
  },
  'socrata-austin-violations': {
    verifiedUrl: 'https://data.austintexas.gov/api/views/6wtj-zbtb.json',
    checkedOn: '2026-11-17',
    fieldStatus: 'assumed',
    assumedFields: ['owner_name'],
    orgs: [{ role: 'owner', nameFields: ['owner_name'] }],
  },
  // Chicago Business Licenses (uupf-x98q): doing_business_as_name, legal_name, address, city, state, zip_code. No phone column. The
  // excluded individual licence types stay excluded by the dataset's extraWhere.
  'socrata-chicago-business': {
    verifiedUrl: 'https://data.cityofchicago.org/api/views/uupf-x98q.json',
    checkedOn: '2026-11-17',
    orgs: [{ role: 'business', nameFields: ['doing_business_as_name', 'legal_name'], homeFields: ['license_description', 'business_activity'], ownerNameFields: ['legal_name'] }],
    site: { addressFields: ['address'], cityField: 'city', stateField: 'state', zipField: 'zip_code', onlyWithOrganisation: true },
  },
};

// --- Datasets ---------------------------------------------------------------------------------

/** Round 46 (review P2-1): how many issue days socrata-dallas-permits reads (its issued_date is text, matched day by day). */
export const DALLAS_ISSUED_DAYS = 14;

/**
 * Round 46: the Dallas issue-day filter. issued_date is TEXT ("11/29/26", MM/DD/YY [3P]), so `issued_date > '...'` would compare strings;
 * an exact match on every spelling of each of the last DALLAS_ISSUED_DAYS Dallas days is safe: zero-padded or not, two- or four-digit year.
 * Inside one calendar year the text order "MM/DD/YY" DESC is newest first; across New Year a December day sorts above a January day,
 * which only changes the order inside the window, never what is read. Literal SoQL, no input.
 */
export function dallasIssuedWhere(now: Date): string {
  const out = new Set<string>();
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: 'numeric', day: 'numeric' });
  for (let i = 0; i < DALLAS_ISSUED_DAYS; i++) {
    const parts = fmt.formatToParts(new Date(now.getTime() - i * 86_400_000));
    const part = (t: 'year' | 'month' | 'day') => Number(parts.find((p) => p.type === t)?.value ?? NaN);
    const [y, m, d] = [part('year'), part('month'), part('day')];
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) continue;
    for (const mm of new Set([String(m).padStart(2, '0'), String(m)])) {
      for (const dd of new Set([String(d).padStart(2, '0'), String(d)])) {
        for (const yy of [String(y).slice(2), String(y)]) out.add(`${mm}/${dd}/${yy}`);
      }
    }
  }
  return `issued_date in (${[...out].map((v) => `'${v}'`).join(',')})`;
}

export const SOCRATA_DATASETS: SocrataDataset[] = [
  // ---- Chicago ----
  {
    id: 'socrata-chicago-permits', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: 'ydr8-5enu',
    statusField: 'permit_status', stageQuery: { dateField: ':updated_at' }, kind: 'permit', subtype: 'permit', idField: 'permit_', dateField: 'issue_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['work_description', 'permit_type'], textFields: ['work_description', 'permit_type', 'work_type'],
    summaryFields: ['permit_type', 'work_type', 'reported_cost'], addressFields: ['street_number', 'street_direction', 'street_name'],
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.cityofchicago.org', 'ydr8-5enu'), fieldSource: 'sourced',
    note: 'Column names sourced. permit_type vocabulary ("PERMIT - NEW CONSTRUCTION", etc.) assumed.',
  },
  {
    id: 'socrata-chicago-311', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: 'v6vf-nfxy',
    kind: 'civic', subtype: '311', idField: 'sr_number', dateField: 'created_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['sr_type'], textFields: ['sr_type'], summaryFields: ['sr_type', 'status', 'zip_code'], zipField: 'zip_code',
    typeFilterField: 'sr_type', cadenceMinutes: 180, verified: true, verifiedUrl: D('data.cityofchicago.org', 'v6vf-nfxy'),
    fieldSource: 'sourced',
  },
  {
    id: 'socrata-chicago-inspections', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: '4ijn-s7e5',
    kind: 'civic', subtype: 'inspection', idField: 'inspection_id', dateField: 'inspection_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['dba_name'], textFields: ['dba_name', 'facility_type', 'violations'], nameField: 'dba_name',
    summaryFields: ['facility_type', 'results', 'inspection_type'], addressFields: ['address'], zipField: 'zip',
    inspectionSummary: [
      { field: 'facility_type', kind: 'list', values: CHICAGO_FACILITY_TYPES },
      { field: 'results', kind: 'list', values: CHICAGO_RESULTS },
      { field: 'inspection_type', kind: 'list', values: CHICAGO_INSPECTION_TYPES },
    ],
    extraWhere: "results = 'Fail'", isFailure: chicagoFail, cadenceMinutes: 720, verified: true,
    verifiedUrl: D('data.cityofchicago.org', '4ijn-s7e5'), fieldSource: 'sourced',
    note: "results = 'Fail' value is assumed from Chicago's public documentation of the field.",
  },
  // ---- New York City ----
  {
    id: 'socrata-nyc-permits', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: 'rbx6-tga4',
    kind: 'permit', subtype: 'permit', idField: 'work_permit', dateField: 'issued_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['job_description', 'work_type'], textFields: ['job_description', 'work_type', 'permittee_s_license_type'],
    summaryFields: ['work_type', 'estimated_job_costs', 'borough'], addressFields: ['house_no', 'street_name', 'borough'], zipField: 'zip_code',
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.cityofnewyork.us', 'rbx6-tga4'), fieldSource: 'sourced',
    note: 'DOB NOW: Build approved permits. The legacy BIS set (ipu4-2q9a) stores dates as text, so it is not used.',
  },
  {
    id: 'socrata-nyc-311', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: 'erm2-nwe9',
    kind: 'civic', subtype: '311', idField: 'unique_key', dateField: 'created_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['complaint_type', 'descriptor'], textFields: ['complaint_type', 'descriptor'], summaryFields: ['complaint_type', 'descriptor', 'borough'],
    zipField: 'incident_zip', typeFilterField: 'complaint_type', cadenceMinutes: 180, verified: true,
    verifiedUrl: D('data.cityofnewyork.us', 'erm2-nwe9'), fieldSource: 'sourced',
    // Round 20: whole-building heat (HPD "HEAT/HOT WATER" with descriptor "ENTIRE BUILDING") and non-residential heat (a business premises)
    // name the building: its BLOCK (from incident_address, a column of the 311 dataset [A]) is kept as a private site contact for members.
    // The public row is unchanged. Apartment-only heat and every other request keep no address at all.
    buildingAddress: { fields: ['incident_address'], when: (get) => isWholeBuildingNyc311(get('complaint_type'), get('descriptor')) },
  },
  {
    id: 'socrata-nyc-inspections', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: '43nn-pn8j',
    kind: 'civic', subtype: 'inspection', idField: 'camis', dateField: 'inspection_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['dba'], textFields: ['dba', 'cuisine_description', 'violation_description'], nameField: 'dba',
    summaryFields: ['violation_description', 'score', 'grade'], addressFields: ['building', 'street', 'boro'], zipField: 'zipcode',
    inspectionSummary: [{ field: 'score', kind: 'score' }, { field: 'grade', kind: 'grade' }],
    isFailure: nycFail, cadenceMinutes: 720, verified: true, verifiedUrl: D('data.cityofnewyork.us', '43nn-pn8j'), fieldSource: 'sourced',
    note: 'One row per violation; the parser dedupes to one signal per camis + inspection_date. Score >= 28 and critical_flag = Critical is assumed.',
  },
  // ---- San Francisco ----
  {
    id: 'socrata-sf-permits', city: 'San Francisco', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.sf.gov', datasetId: 'i98e-djp9',
    statusField: 'status', stageQuery: { dateField: 'status_date' }, kind: 'permit', subtype: 'permit', idField: 'permit_number', dateField: 'issued_date', locationField: 'location',
    titleFields: ['description', 'permit_type_definition'], textFields: ['description', 'permit_type_definition', 'proposed_use'],
    summaryFields: ['permit_type_definition', 'estimated_cost', 'status'], addressFields: ['street_number', 'street_name', 'street_suffix'], zipField: 'zipcode',
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.sf.gov', 'i98e-djp9'), fieldSource: 'sourced',
    note: 'data.sfgov.org redirects (302) to data.sf.gov; both hosts serve SODA.',
  },
  {
    id: 'socrata-sf-311', city: 'San Francisco', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.sf.gov', datasetId: 'vw6y-z8j6',
    kind: 'civic', subtype: '311', idField: 'service_request_id', dateField: 'requested_datetime', latField: 'lat', lonField: 'long',
    titleFields: ['service_name', 'service_subtype'], textFields: ['service_name', 'service_subtype', 'service_details'],
    summaryFields: ['service_name', 'service_subtype', 'service_details'], freeTextFields: ['service_details'], typeFilterField: 'service_name', cadenceMinutes: 180,
    verified: true, verifiedUrl: D('data.sf.gov', 'vw6y-z8j6'), fieldSource: 'sourced',
  },
  {
    id: 'socrata-sf-inspections', city: 'San Francisco', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.sf.gov', datasetId: 'pyih-qa8i',
    kind: 'civic', subtype: 'inspection', idField: 'inspection_id', dateField: 'inspection_date', latField: 'business_latitude', lonField: 'business_longitude',
    titleFields: ['business_name'], textFields: ['business_name', 'violation_description'], nameField: 'business_name',
    summaryFields: ['violation_description', 'inspection_score'], addressFields: ['business_address'],
    inspectionSummary: [{ field: 'inspection_score', kind: 'score' }],
    isFailure: (r) => Number(r.inspection_score) < 70, cadenceMinutes: 720, verified: false, verifiedUrl: D('data.sf.gov', 'pyih-qa8i'),
    fieldSource: 'sourced', note: 'DISABLED: dataset is "Health Inspection Scores (2016-2019)", last updated 2021-09-24. No current SF inspection set verified.',
  },
  // ---- Austin ----
  {
    id: 'socrata-austin-permits', city: 'Austin', state: 'TX', tz: 'America/Chicago', domain: 'data.austintexas.gov', datasetId: '3syk-w9eu',
    kind: 'permit', subtype: 'permit', idField: 'permit_number', dateField: 'issue_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['description', 'permit_type_desc'], textFields: ['description', 'permit_type_desc', 'work_class', 'permit_class_mapped'],
    summaryFields: ['permit_type_desc', 'work_class', 'permit_class_mapped', 'total_job_valuation'], addressFields: ['original_address1'], zipField: 'original_zip',
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.austintexas.gov', '3syk-w9eu'), fieldSource: 'sourced',
    note: 'Round 28: permit_class_mapped (only "Commercial" or "Residential" in the 30 days to 2026-11-24, read from the SODA API $group query) is a summary part, so routing (permit-routing.ts applyRecordClass) and the property filter (work-profile.ts) see the class. Before, it was classifier text only and a $60M commercial build routed to movers and lawn care.',
  },
  {
    id: 'socrata-austin-311', city: 'Austin', state: 'TX', tz: 'America/Chicago', domain: 'data.austintexas.gov', datasetId: 'xwdj-i9he',
    kind: 'civic', subtype: '311', idField: 'sr_number', dateField: 'sr_created_date', latField: 'sr_location_lat', lonField: 'sr_location_long',
    titleFields: ['sr_type_desc'], textFields: ['sr_type_desc'], summaryFields: ['sr_type_desc', 'sr_department_desc', 'sr_status_desc'],
    zipField: 'sr_location_zip_code', typeFilterField: 'sr_type_desc', cadenceMinutes: 180, verified: true,
    verifiedUrl: D('data.austintexas.gov', 'xwdj-i9he'), fieldSource: 'sourced',
  },
  {
    id: 'socrata-austin-inspections', city: 'Austin', state: 'TX', tz: 'America/Chicago', domain: 'data.austintexas.gov', datasetId: 'ecmv-9xxi',
    kind: 'civic', subtype: 'inspection', idField: 'inspectionid', dateField: 'inspection_date', latField: 'lat', lonField: 'lng',
    titleFields: ['restaurant_name'], textFields: ['restaurant_name', 'process_description'], nameField: 'restaurant_name',
    summaryFields: ['process_description', 'score'], addressFields: ['address'], zipField: 'zip_code',
    inspectionSummary: [{ field: 'process_description', kind: 'list', values: AUSTIN_PROCESS_DESCRIPTIONS }, { field: 'score', kind: 'score' }],
    extraWhere: 'score < 70', isFailure: austinFail, lookbackOverride: 30, cadenceMinutes: 720, verified: true, verifiedUrl: D('data.austintexas.gov', 'ecmv-9xxi'),
    fieldSource: 'sourced', note: 'score is a number column (sourced). The < 70 failing threshold is assumed. Dataset last updated 2026-11-01. Round 15 S: never stored a row; no HTTP or shape error was ever recorded (holler_scan_runs.error is null), so the 7 day window on a failing-score-only filter was simply empty while the portal lags weeks behind. Window widened to 30 days (UNVERIFIED live: WebFetch of data.austintexas.gov was denied in that session). If the next run returns rows but stores none, check that inspectionid, lat and lng exist: an old third-party reader of this dataset (rubydoc eaternet) used Address as one location column and no inspection id.',
  },
  // ---- Seattle ----
  {
    id: 'socrata-seattle-permits', city: 'Seattle', state: 'WA', tz: 'America/Los_Angeles', domain: 'data.seattle.gov', datasetId: '76t5-zqzr',
    kind: 'permit', subtype: 'permit', idField: 'permitnum', dateField: 'issueddate', latField: 'latitude', lonField: 'longitude',
    titleFields: ['description', 'permittypedesc'], textFields: ['description', 'permittypedesc', 'permitclass'],
    summaryFields: ['permittypedesc', 'permitclass', 'estprojectcost'], addressFields: ['originaladdress1'], zipField: 'originalzip',
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.seattle.gov', '76t5-zqzr'), fieldSource: 'sourced',
  },
  {
    id: 'socrata-seattle-311', city: 'Seattle', state: 'WA', tz: 'America/Los_Angeles', domain: 'data.seattle.gov', datasetId: '5ngg-rpne',
    kind: 'civic', subtype: '311', idField: 'servicerequestnumber', dateField: 'createddate', latField: 'latitude', lonField: 'longitude',
    titleFields: ['webintakeservicerequests'], textFields: ['webintakeservicerequests', 'departmentname'], summaryFields: ['departmentname', 'webintakeservicerequests'],
    zipField: 'zipcode', cadenceMinutes: 180, verified: false, verifiedUrl: D('data.seattle.gov', '5ngg-rpne'), fieldSource: 'sourced',
    note: 'DISABLED: dataset and columns verified, but it has no request-type column (only department + a web-intake flag), so rows cannot be classified into trades.',
  },
  // ---- Los Angeles ----
  {
    id: 'socrata-la-permits', city: 'Los Angeles', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.lacity.org', datasetId: 'pi9x-tg5x',
    kind: 'permit', subtype: 'permit', idField: 'permit_nbr', dateField: 'issue_date', latField: 'lat', lonField: 'lon',
    titleFields: ['work_desc', 'permit_sub_type'], textFields: ['work_desc', 'permit_type', 'permit_sub_type', 'use_desc'],
    summaryFields: ['permit_type', 'permit_sub_type', 'valuation'], addressFields: ['primary_address'], zipField: 'zip_code',
    lookbackOverride: 14, maxPages: 4, cadenceMinutes: 360, verified: true, verifiedUrl: D('data.lacity.org', 'pi9x-tg5x'), fieldSource: 'sourced',
    note: 'Round 15 S: the portal refreshes WEEKLY (metadata custom field "Refresh rate = Weekly", rowsUpdatedAt 2026-11-16) and issue_date is date-only and runs about 2 days behind the refresh (max issue_date 2026-11-14 on 2026-11-22, 16 rows that day, 225 to 307 on a full day). The old 7 day window went empty 5 days after each refresh, so 3 runs in a row returned 0 rows. 14 days spans one weekly refresh plus its lag; a weekly batch is about 1,500 rows, so up to 4 pages of 500 are read. Repeats are absorbed by unique(source, external_id). LA 311 and LA inspection datasets: no ID verified, not included.',
  },
  // ---- Dallas ----
  {
    id: 'socrata-dallas-311', city: 'Dallas', state: 'TX', tz: 'America/Chicago', domain: 'www.dallasopendata.com', datasetId: 'd7e7-envw',
    kind: 'civic', subtype: '311', idField: 'unique_key', dateField: 'created_date', latLonTextField: 'lat_location',
    fallbackCenter: { lat: 32.7767, lon: -96.797 },
    titleFields: ['service_request_type'], textFields: ['service_request_type', 'department'], summaryFields: ['service_request_type', 'department', 'status'],
    typeFilterField: 'service_request_type', cadenceMinutes: 180, verified: true, verifiedUrl: D('www.dallasopendata.com', 'd7e7-envw'),
    // Round 20 (NEXT, owner decision): a request about the condition of a property gives a PRIVATE block-level site (lib/signals/site-311.ts).
    // The address column name `address` is ASSUMED (scout [A]); this live dataset sends no $select, so a missing column only leaves the site out.
    site311: { addressFields: ['address'], typeFields: ['service_request_type'], propertyTypes: PROPERTY_CONDITION_311_RE },
    fieldSource: 'sourced', note: 'lat_location is a text column; its string format is assumed (parsed as two decimals), else falls back to city centre. Round 20: property-condition requests keep a private block-level site from the address column (assumed name; the public row is unchanged).',
  },
  {
    id: 'socrata-dallas-permits', city: 'Dallas', state: 'TX', tz: 'America/Chicago', domain: 'www.dallasopendata.com', datasetId: 'e7gq-4sah',
    kind: 'permit', subtype: 'permit', idField: 'permit_number', dateField: 'issued_date',
    // Round 19 coverage: ON PROBATION. issued_date is TEXT (MM/DD/YY), so the window and order use the system column :updated_at and the
    // issue date is parsed in code; a row issued more than 30 days ago is dropped. No coordinates: the ZIP centroid places the row.
    queryDateField: ':updated_at', dateFormat: 'mdy', maxRecordAgeDays: 30, zipCentroid: { near: { lat: 32.7767, lon: -96.797 }, maxMi: 40 }, strictAddress: true, schemaUnverified: true,
    // Round 46: round 37's six pages ordered `:updated_at DESC, permit_number`: the city reloads the whole dataset, so every row shares one
    // :updated_at and the ascending permit number put the OLDEST permits first (3,000 rows, newest issued 2020-11-19, "no rows in the last
    // 30 days" on every run since the 2026-11-30 deploy). The dataset is NOT frozen: one page ordered by :updated_at alone returned current
    // permits on all 31 runs from 2026-11-23 to 11-30 (1,034 samples issued 2026-11-19 to 11-29), but only by the portal's own row order.
    // Review P2-1: newest first BY DESIGN now. issued_date is text, so it cannot be compared with `>`, but it can be matched exactly:
    // dallasIssuedWhere keeps only the last DALLAS_ISSUED_DAYS days (every spelling of each day), and the order is issued_date DESC (right
    // inside one year; see dallasIssuedWhere), then permit_number DESC (unique, so paging is stable). Six pages cover the window
    // (about 190 permits a day [3P]). If the spelling is not one of those tried, the run is quiet and says so; no wrong row is ever read.
    extraWhereAt: dallasIssuedWhere, orderBy: 'issued_date DESC, permit_number DESC', maxPages: 6,
    titleFields: ['work_description', 'permit_type'], textFields: ['work_description', 'permit_type', 'land_use'],
    summaryFields: ['permit_type', 'value'], addressFields: ['street_address'], zipField: 'zip_code', cadenceMinutes: 360,
    verified: true, probation: true, verifiedUrl: D('www.dallasopendata.com', 'e7gq-4sah'), fieldSource: 'sourced',
    note: 'ON PROBATION (round 19 coverage). Column names were read from the CSV on 2026-11-21 (rows of 2018); a third party measured 5,481 permits in October 2026 and contractor / value filled on only 4 of 2,855 November permits (COVERAGE-research.md 1.1 A, [3P]). issued_date is TEXT in MM/DD/YY form: never compared in SoQL. No coordinates: rows are placed at their ZIP centroid (approxLocation). Promote only after /api/admin/coverage-probe?source=socrata-dallas-permits shows current rows.',
  },
  // ---- New Orleans ----
  {
    id: 'socrata-nola-permits', city: 'New Orleans', state: 'LA', tz: 'America/Chicago', domain: 'data.nola.gov', datasetId: 'rcm3-fn58',
    statusField: 'currentstatus', stageQuery: { dateField: ':updated_at' }, kind: 'permit', subtype: 'permit', idField: 'numstring', dateField: 'issuedate', locationField: 'location_1',
    titleFields: ['description', 'type'], textFields: ['description', 'type', 'projectname'],
    summaryFields: ['type', 'currentstatus', 'constrval'], addressFields: ['address'], cadenceMinutes: 360,
    verified: true, verifiedUrl: D('data.nola.gov', 'rcm3-fn58'), fieldSource: 'sourced',
  },
  {
    id: 'socrata-nola-311', city: 'New Orleans', state: 'LA', tz: 'America/Chicago', domain: 'data.nola.gov', datasetId: '2jgv-pqrq',
    kind: 'civic', subtype: '311', idField: 'service_request', dateField: 'date_created', latField: 'latitude', lonField: 'longitude',
    titleFields: ['request_type', 'request_reason'], textFields: ['request_type', 'request_reason'],
    summaryFields: ['request_type', 'request_reason', 'request_status'], typeFilterField: 'request_type', cadenceMinutes: 180,
    verified: true, verifiedUrl: D('data.nola.gov', '2jgv-pqrq'), fieldSource: 'sourced',
  },
  // ---- Baton Rouge ----
  {
    id: 'socrata-batonrouge-permits', city: 'Baton Rouge', state: 'LA', tz: 'America/Chicago', domain: 'data.brla.gov', datasetId: '7fq7-8j7r',
    kind: 'permit', subtype: 'permit', idField: 'permitnumber', dateField: 'issueddate', latField: 'lat', lonField: 'long',
    titleFields: ['projectdescription', 'permittype'], textFields: ['projectdescription', 'permittype', 'designation'],
    summaryFields: ['permittype', 'designation', 'projectvalue'], addressFields: ['streetaddress'], zipField: 'zip',
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.brla.gov', '7fq7-8j7r'), fieldSource: 'sourced',
  },
  {
    id: 'socrata-batonrouge-311', city: 'Baton Rouge', state: 'LA', tz: 'America/Chicago', domain: 'data.brla.gov', datasetId: '7ixm-mnvx',
    kind: 'civic', subtype: '311', idField: 'id', dateField: 'createdate', latField: 'latitude', lonField: 'longitude',
    titleFields: ['typename'], textFields: ['typename', 'parenttype', 'comments'], summaryFields: ['parenttype', 'typename', 'statusdesc'],
    typeFilterField: 'typename', cadenceMinutes: 180, verified: false, verifiedUrl: D('data.brla.gov', '7ixm-mnvx'), fieldSource: 'sourced',
    note: 'DISABLED (round 15 S): the feed stopped. Metadata rowsUpdatedAt 2026-10-28 10:26 UTC and max(createdate) = 2026-10-27T22:54 when read on 2026-11-22, although the description says "Updated daily". No other Baton Rouge 311 dataset exists on data.brla.gov (catalog search for "311": only 7ixm-mnvx), and catalog.data.gov shows no retirement or replacement note. The maps.brla.gov ArcGIS service "311_Citizen_Request_for_Service_All_Requests" was not checked (fetch denied) and is not used. Re-enable (verified: true) when max(createdate) is within 3 days of today. Columns read from metadata 2026-11-22: id, statusdesc, createdate, parenttype, typename, comments, latitude, longitude, etc.',
  },
  // ---- Cincinnati ----
  {
    id: 'socrata-cincinnati-permits', city: 'Cincinnati', state: 'OH', tz: 'America/New_York', domain: 'data.cincinnati-oh.gov', datasetId: 'thvx-5mem',
    kind: 'permit', subtype: 'permit', idField: 'number_key', dateField: 'date_issued', fallbackCenter: { lat: 39.1031, lon: -84.512 },
    titleFields: ['desc_of_work', 'comp_type_desc'], textFields: ['desc_of_work', 'comp_type_desc', 'sub_type_desc'],
    summaryFields: ['comp_type_desc', 'sub_type_desc'], addressFields: ['location'], cadenceMinutes: 360,
    verified: true, verifiedUrl: D('data.cincinnati-oh.gov', 'thvx-5mem'), fieldSource: 'sourced',
    note: 'No lat/lon columns (location is text), so signals carry the city centre and data.approxLocation = true. Rows are plan-review comments; the parser dedupes on number_key.',
  },
  {
    id: 'socrata-cincinnati-311', city: 'Cincinnati', state: 'OH', tz: 'America/New_York', domain: 'data.cincinnati-oh.gov', datasetId: 'gcej-gmiw',
    kind: 'civic', subtype: '311', idField: 'sr_number', dateField: 'date_created', latField: 'latitude', lonField: 'longitude',
    titleFields: ['sr_type_desc'], textFields: ['sr_type_desc', 'group_title'], summaryFields: ['sr_type_desc', 'group_title', 'sr_status'],
    zipField: 'zipcode', typeFilterField: 'sr_type_desc', cadenceMinutes: 180, verified: true,
    verifiedUrl: D('data.cincinnati-oh.gov', 'gcej-gmiw'), fieldSource: 'sourced',
  },
  // ======================= Round 2 (U3 coverage), all checked 2026-11-17 =======================
  // Verification: metadata from https://<domain>/api/views/<id>.json (column names + types, rowsUpdatedAt), plus a live
  // `$select=max(<date col>)` or group-by query on /resource/<id>.json to confirm recent records and value vocabularies.
  // ---- More permit cities ----
  {
    id: 'socrata-cambridge-permits', city: 'Cambridge', state: 'MA', tz: 'America/New_York', domain: 'data.cambridgema.gov', datasetId: '3wsm-e5jx',
    statusField: 'status', stageQuery: { dateField: ':updated_at' }, kind: 'permit', subtype: 'permit', idField: 'id', dateField: 'issue_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['permit_type'], textFields: ['permit_type'], summaryFields: ['permit_type', 'status'], addressFields: ['full_address'],
    windowForwardDays: 0, cadenceMinutes: 360, verified: true, verifiedUrl: D('data.cambridgema.gov', '3wsm-e5jx'), fieldSource: 'sourced',
    note: 'Cambridge Permit Finder. Updated 2026-11-17, max issue_date 2026-11-13, 559 rows since Nov 1. The set has only permit_type (Electrical, Plumbing, Mechanical, Roof, Tree Removal, Dumpster...) so only trade-like types map.',
  },
  {
    id: 'socrata-norfolk-permits', city: 'Norfolk', state: 'VA', tz: 'America/New_York', domain: 'data.norfolk.gov', datasetId: 'fahm-yuh4',
    statusField: 'status', stageQuery: { dateField: ':updated_at' }, kind: 'permit', subtype: 'permit', idField: 'permit_number', dateField: 'issue_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['work_type', 'type'], textFields: ['type', 'work_type', 'use_type'], summaryFields: ['type', 'work_type', 'project_cost'], addressFields: ['address'],
    windowForwardDays: 0, cadenceMinutes: 360, verified: true, verifiedUrl: D('data.norfolk.gov', 'fahm-yuh4'), fieldSource: 'sourced',
    note: 'Updated 2026-11-16. issue_date holds future dates (max 2026-12-24), so the query caps it at now (windowForwardDays 0).',
  },
  {
    id: 'socrata-buffalo-permits', city: 'Buffalo', state: 'NY', tz: 'America/New_York', domain: 'data.buffalony.gov', datasetId: '9p2d-f3yt',
    kind: 'permit', subtype: 'permit', idField: 'apno', dateField: 'issued', latField: 'latitude', lonField: 'longitude',
    titleFields: ['descofwork', 'aptype'], textFields: ['descofwork', 'aptype'], summaryFields: ['aptype', 'value'], addressFields: ['stname'], zipField: 'zip',
    windowForwardDays: 0, cadenceMinutes: 360, verified: true, verifiedUrl: D('data.buffalony.gov', '9p2d-f3yt'), fieldSource: 'sourced',
    note: 'Updated 2026-11-16, max issued 2026-11-15, 428 rows since Nov 1. aptype values seen: REPAIR, ELECTRICAL, PLUMBING, HEATING, FENDRIVE, GC, TEAROUT. Only the street name is published, no house number.',
  },
  {
    id: 'socrata-montgomery-permits', city: 'Montgomery County', state: 'MD', countyAnchor: { lat: 39.084, lon: -77.1528 }, tz: 'America/New_York', domain: 'data.montgomerycountymd.gov', datasetId: 'm88u-pqki',
    statusField: 'status', stageQuery: { dateField: ':updated_at' }, kind: 'permit', subtype: 'permit', idField: 'permitno', dateField: 'issueddate', locationField: 'location',
    titleFields: ['description', 'worktype'], textFields: ['description', 'worktype', 'applicationtype'], summaryFields: ['worktype', 'declaredvaluation', 'status'],
    addressFields: ['stno', 'predir', 'stname', 'suffix', 'postdir'], zipField: 'zip',
    lookbackOverride: 30, windowForwardDays: 0, cadenceMinutes: 720, verified: true, verifiedUrl: D('data.montgomerycountymd.gov', 'm88u-pqki'), fieldSource: 'sourced',
    note: 'Residential Permit. rowsUpdatedAt 2026-11-13 but max issueddate is 2026-10-28, so the portal lags about 2 weeks: 30 day lookback. The Commercial set (i26v-w6bd) has the same columns but was last updated 2026-10-30 and is left out.',
  },
  {
    id: 'socrata-orlando-permits', city: 'Orlando', state: 'FL', tz: 'America/New_York', domain: 'data.cityoforlando.net', datasetId: 'ryhf-m453',
    kind: 'permit', subtype: 'permit', idField: 'permit_number', dateField: 'issue_permit_date', locationField: 'geocoded_column',
    titleFields: ['project_name', 'worktype', 'application_type'], textFields: ['worktype', 'application_type', 'project_name', 'plan_review_type'],
    summaryFields: ['application_type', 'worktype', 'estimated_cost'], addressFields: ['permit_address'],
    windowForwardDays: 0, cadenceMinutes: 360, verified: true, verifiedUrl: D('data.cityoforlando.net', 'ryhf-m453'), fieldSource: 'sourced',
    note: 'Updated 2026-11-16, max issue_permit_date 2026-11-16. worktype values seen: Roof, Repair, LowVoltage, New, Alt, Irrigation, Sign, Fence. property_owner_name and contractor columns are never read.',
  },
  {
    id: 'socrata-pgcounty-permits', city: "Prince George's County", state: 'MD', countyAnchor: { lat: 38.8296, lon: -76.8466 }, tz: 'America/New_York', domain: 'data.princegeorgescountymd.gov', datasetId: 'weik-ttee',
    kind: 'permit', subtype: 'permit', idField: 'permit_case_id', dateField: 'permit_issuance_date', fallbackCenter: { lat: 38.8296, lon: -76.8466 },
    titleFields: ['case_name', 'permit_type'], textFields: ['case_name', 'permit_type', 'permit_category'], summaryFields: ['permit_type', 'permit_category', 'expected_construction_cost'],
    addressFields: ['street_address'], zipField: 'zip_code', windowForwardDays: 0, cadenceMinutes: 720, verified: false,
    verifiedUrl: D('data.princegeorgescountymd.gov', 'weik-ttee'), fieldSource: 'sourced',
    note: 'DISABLED: columns verified, but the latest permit_issuance_date is 2026-09-25 (rowsUpdatedAt 2026-10-01), so a 7 day window returns nothing. location is a text column.',
  },
  // ---- More 311 cities ----
  {
    id: 'socrata-kansascity-311', city: 'Kansas City', state: 'MO', tz: 'America/Chicago', domain: 'data.kcmo.org', datasetId: 'd4px-6rwg',
    kind: 'civic', subtype: '311', idField: 'workorder_', dateField: 'open_date_time', latField: 'latitude', lonField: 'longitude',
    titleFields: ['issue_type', 'issue_sub_type'], textFields: ['issue_type', 'issue_sub_type', 'reported_issue'], summaryFields: ['issue_type', 'issue_sub_type', 'current_status'],
    typeFilterField: 'issue_type', cadenceMinutes: 180, verified: true, verifiedUrl: D('data.kcmo.org', 'd4px-6rwg'), fieldSource: 'sourced',
    note: 'Updated 2026-11-16, max open_date_time 2026-11-16. issue_type values seen: Property Violations, Illegal Dumping, Trash Recycling Bulky Services, Healthy Homes, Trees City Row. KC building permits (ntw8-aacc, last updated 2025-06) and Property Violations (nhtf-e75a, archived 2022) are stale and not used.',
  },
  {
    id: 'socrata-cambridge-311', city: 'Cambridge', state: 'MA', tz: 'America/New_York', domain: 'data.cambridgema.gov', datasetId: '2z9k-mv9g',
    kind: 'civic', subtype: '311', idField: 'ticket_id', dateField: 'ticket_created_date_time', latField: 'lat', lonField: 'lng',
    titleFields: ['issue_type'], textFields: ['issue_type', 'issue_category'], summaryFields: ['issue_type', 'ticket_status'],
    typeFilterField: 'issue_type', cadenceMinutes: 180, verified: true, verifiedUrl: D('data.cambridgema.gov', '2z9k-mv9g'), fieldSource: 'sourced',
    note: 'Commonwealth Connect, updated 2026-11-17. issue_description (free text from residents) is never read.',
  },
  {
    id: 'socrata-oakland-311', city: 'Oakland', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.oaklandca.gov', datasetId: 'quth-gb8e',
    kind: 'civic', subtype: '311', idField: 'requestid', dateField: 'datetimeinit', locationField: 'reqaddress',
    titleFields: ['reqcategory', 'description'], textFields: ['reqcategory', 'description'], summaryFields: ['reqcategory', 'description', 'status'], freeTextFields: ['description'], zipField: 'zipcode',
    typeFilterField: 'reqcategory', cadenceMinutes: 180, verified: true, verifiedUrl: D('data.oaklandca.gov', 'quth-gb8e'), fieldSource: 'sourced',
    note: 'Updated 2026-11-16, max datetimeinit 2026-11-15. reqcategory values seen: ILLDUMP, BLDGMAINT, TREES, GRAFFITI, ABANDONED AUTO. reqaddress is a location column; its JSON shape is assumed (GeoJSON or {latitude,longitude}).',
  },
  // ---- Code and building violations ----
  {
    id: 'socrata-chicago-violations', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: '22u3-xenr',
    kind: 'civic', subtype: 'violation', idField: 'id', dateField: 'violation_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['violation_description'], textFields: ['violation_description'], summaryFields: ['violation_description', 'violation_status'], addressFields: ['address'],
    extraWhere: "violation_status = 'OPEN'", cadenceMinutes: 360, verified: true, verifiedUrl: D('data.cityofchicago.org', '22u3-xenr'), fieldSource: 'sourced',
    note: 'Building Violations, updated 2026-11-17. violation_status values seen: OPEN, COMPLIED, NO ENTRY. violation_inspector_comments is free text and is never read. Many rows are elevator or inspection-scheduling codes; the rules drop those.',
  },
  {
    id: 'socrata-austin-violations', city: 'Austin', state: 'TX', tz: 'America/Chicago', domain: 'data.austintexas.gov', datasetId: '6wtj-zbtb',
    kind: 'civic', subtype: 'violation', idField: 'case_id', dateField: 'opened_date', latField: 'latitude', lonField: 'longitude',
    titleFields: ['description'], textFields: ['description', 'case_type'], summaryFields: ['description', 'status'], freeTextFields: ['description'], addressFields: ['address'], zipField: 'zip_code',
    cadenceMinutes: 360, verified: true, verifiedUrl: D('data.austintexas.gov', '6wtj-zbtb'), fieldSource: 'sourced',
    note: 'Austin Code Complaint Cases, updated 2026-11-17. description values seen: Property Abatement, Land Use Violation(s), Structure Condition Violation(s), Work Without Permit. The inspector column is never read.',
  },
  // ---- New business licenses and registrations (record only newly issued / started rows) ----
  {
    id: 'socrata-chicago-business', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: 'uupf-x98q',
    kind: 'civic', subtype: 'business', idField: 'id', dateField: 'date_issued', latField: 'latitude', lonField: 'longitude',
    titleFields: [], textFields: ['license_description', 'business_activity'],
    summaryFields: ['license_description', 'business_activity'], zipField: 'zip_code',
    // Round 20 (NEXT, owner decision: a business premises is a place to go): the summary also prints the premises address, by the SAME rule
    // that already stores the private site contact (a name that passed, not a home-based activity, cleanAddress). Nothing else changes.
    premises: CONTACT_SPECS['socrata-chicago-business'],
    extraWhere: "application_type = 'ISSUE' AND license_description NOT IN ('Pop-Up Retail User','Peddler License','Pharmaceutical Representative','Shared Housing Unit Operator','Pop-Up Food Est. User - Tier I')", windowForwardDays: 0, cadenceMinutes: 720, verified: true,
    verifiedUrl: D('data.cityofchicago.org', 'uupf-x98q'), fieldSource: 'sourced',
    note: "Business Licenses - Current Active, updated 2026-11-13. application_type = 'ISSUE' (new license; RENEW rows are 80% of the set and excluded), max date_issued for ISSUE 2026-11-16. PRIVACY: the public parser reads no name column: the title is the license type only, the summary holds no street address, and individual license types are excluded (live group-by of license_description for ISSUE rows, 2026-11-17). Only the contact spec (CONTACT_SPECS['socrata-chicago-business']) reads names: doing_business_as_name, then legal_name, and each value goes through the licence name rule (lib/contacts/trade-name.ts cleanBusinessName, round 18) and, when it passes, only into the private contacts table (migration 0006, service role only), never into title, summary or data. 12 of 60 live DBA values were bare personal names and fail the classifier; the site address (address, city, state, zip_code) is stored only when a name passed. Account fields are never read. Shared Housing Unit Operator rows (home addresses) are excluded by the query.",
  },
  {
    id: 'socrata-sf-business', city: 'San Francisco', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.sf.gov', datasetId: 'g8m3-pdis',
    kind: 'civic', subtype: 'business', idField: 'uniqueid', dateField: 'location_start_date', locationField: 'location',
    titleFields: [], textFields: ['lic_code_description', 'lic_code_descriptions_list', 'self_reported_naics_code'], summaryFields: ['lic_code_description'],
    zipField: 'business_zip', naicsField: 'self_reported_naics_code',
    extraWhere: "city = 'San Francisco' AND location_end_date IS NULL AND (lic_code_description IS NULL OR lic_code_description NOT IN ('TATTOO, BODY PIERCING, PRACTITIONER','GENERAL MASSAGE PRACTITIONER','OUTCALL MASSAGE SERVICE','TOW CAR DRIVER','RENEWAL OF COMMERCIAL DOG WALKER - OWNER','RENEWAL OF COMMERCIAL DOG WALKER - EMPLOYEE','TOUR GUIDE: OWNER - WALKING'))", windowForwardDays: 0,
    cadenceMinutes: 720, verified: true, verifiedUrl: D('data.sf.gov', 'g8m3-pdis'), fieldSource: 'sourced',
    note: 'Registered Business Locations, updated 2026-11-15. The dataset covers every business registered in the city, including ones located in other cities (live 2026-11-17: Clovis, Livermore, San Jose, Fremont, Stockton, even New York), so the query keeps only city = San Francisco (verify round 2 P2-3). location_start_date holds future dates (max 2028-02-26), so the query caps it at now. PRIVACY: the public parser reads no name column (dba_name, ownership_name): 11 of 60 live dba_name values were bare personal names (for example Kelly Lewis). Only the private contact spec (CONTACT_SPECS, round 18) reads dba_name, through the licence name rule (lib/contacts/trade-name.ts cleanBusinessName); ownership_name is read only to compare with the name (round 18 redo 2), never stored or shown. Title is the license type only, no street address, individual practitioner types are excluded. uniqueid is assumed unique per row. self_reported_naics_code (a 6-digit NAICS code, never a name) is read as a text field only so the parser can tell a live feed from a changed one: live 2026-11-17, 267 of 268 rows since 2026-11-03 have no lic_code_description and every row has the NAICS code (review verify.md N2).',
  },
  {
    id: 'socrata-la-business', city: 'Los Angeles', state: 'CA', tz: 'America/Los_Angeles', domain: 'data.lacity.org', datasetId: '6rrh-rzua',
    kind: 'civic', subtype: 'business', idField: 'location_account', dateField: 'location_start_date', locationField: 'location_1',
    titleFields: [], textFields: ['primary_naics_description'], summaryFields: ['primary_naics_description'],
    zipField: 'zip_code', areaGuard: { near: { lat: 34.0522, lon: -118.2437 }, maxMi: 30, box: { minLat: 32.5, maxLat: 42.1, minLon: -124.5, maxLon: -114.1 } },
    extraWhere: "location_end_date IS NULL AND (primary_naics_description IS NULL OR primary_naics_description NOT IN ('Independent artists, writers, & performers','Motion picture & video industries (except video rental)','Lessors of real estate (including mini warehouses & self-storage units)','All other personal services','Individual & family services','Home health care services','Legal services','Offices of physicians (except mental health specialists)','Offices of mental health practitioners (except physicians)','Offices of all other miscellaneous health practitioners','Offices of physical, occupational & speech therapists, & audiologists','Offices of real estate agents & brokers','Agents & managers for artists, athletes, entertainers, & other public figures','Other direct selling establishments (including door-to-door retailing, frozen food plan providers, party plan merchandisers, & coffee-break service providers)','Other Personal Care Services','Musical Groups and Artists','Other Management Consulting Services'))", windowForwardDays: 0,
    cadenceMinutes: 720, verified: true, verifiedUrl: D('data.lacity.org', '6rrh-rzua'), fieldSource: 'sourced',
    note: 'Listing of Active Businesses, updated 2026-11-16. location_start_date holds future dates (max 2027-04-17), so the query caps it at now. PRIVACY: the public parser reads no name column (dba_name, business_name): both can be a sole proprietor personal name. Only the private contact spec (CONTACT_SPECS, round 18) reads them, through the licence name rule (lib/contacts/trade-name.ts cleanBusinessName). Title is the NAICS description only, no street address. Sole-proprietor-heavy NAICS groups are excluded (live group-by 2026-11-17; the last three spellings were seen live by the verification review, verify.md P2-7).',
  },
  {
    id: 'socrata-nyc-business', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: 'w7w3-xahh',
    kind: 'civic', subtype: 'business', idField: 'license_nbr', dateField: 'license_creation_date', latField: 'latitude', lonField: 'longitude',
    fallbackCenter: { lat: 40.7128, lon: -74.006 },
    titleFields: [], textFields: ['business_category', 'license_type'], summaryFields: ['business_category'],
    zipField: 'address_zip', areaGuard: { near: { lat: 40.7128, lon: -74.006 }, maxMi: 22, box: { minLat: 40.4, maxLat: 45.1, minLon: -79.8, maxLon: -71.8 } },
    extraWhere: "license_status = 'Active' AND business_category NOT IN ('Tow Truck Driver','Sightseeing Guide','Ticket Seller Individual','Pedicab Driver','Process Server Individual')",
    lookbackOverride: 30, windowForwardDays: 0, cadenceMinutes: 720, verified: true, verifiedUrl: D('data.cityofnewyork.us', 'w7w3-xahh'), fieldSource: 'sourced',
    note: 'DCWP Issued Licenses, updated 2026-11-06, max license_creation_date 2026-10-30, hence the 30 day lookback. Individual licences (drivers, guides) are excluded; PRIVACY: the public parser reads no name column (dba_trade_name, business_name): both can be a person. Only the private contact spec (CONTACT_SPECS, round 18) reads them, through the licence name rule (lib/contacts/trade-name.ts cleanBusinessName). Title is the business category, no street address.',
  },
  {
    id: 'socrata-orlando-business', city: 'Orlando', state: 'FL', tz: 'America/New_York', domain: 'data.cityoforlando.net', datasetId: '7388-4re5',
    kind: 'civic', subtype: 'business', idField: 'case_number', dateField: 'business_open_date', locationField: 'geocoded_column',
    titleFields: [], textFields: ['license_type', 'license_category'], summaryFields: ['license_type', 'license_category'],
    extraWhere: "business_close_date IS NULL AND license_category NOT IN ('PROFES','PEDDLE','MASSEU') AND license_type NOT IN ('INSURANCE ADJUSTER','INSTRUCTOR/TUTOR','MISC PEDDLER','FOOD PEDDLER')", windowForwardDays: 0,
    cadenceMinutes: 720, verified: true, verifiedUrl: D('data.cityoforlando.net', '7388-4re5'), fieldSource: 'sourced',
    note: 'Business Tax Receipts, updated 2026-11-16, 214 rows opened since Oct 15. business_open_date holds garbage future dates (max year 8201), so the query caps it at now. business_owner_name is read only to compare with the name (round 18 redo 2), never stored or shown; email and phone are never read. PRIVACY: the public parser does not read business_name either: 18 of 60 live values were personal names (nurse practitioners, sole proprietors). Only the private contact spec (CONTACT_SPECS, round 18) reads it, through the licence name rule (lib/contacts/trade-name.ts cleanBusinessName). Title is the license type only, no street address, and the PROFES, PEDDLE and MASSEU categories (individuals, 2026-11-17 group-by) are excluded.',
  },
  // ---- Special event and film permits (upcoming events: window runs forward) ----
  {
    id: 'socrata-nyc-events', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: 'tvpp-9vvx',
    kind: 'event', subtype: 'event-permit', idField: 'event_id', dateField: 'start_date_time', endDateField: 'end_date_time',
    fallbackCenter: { lat: 40.7128, lon: -74.006 },
    titleFields: ['event_type'], textFields: ['event_type'], summaryFields: ['event_type', 'event_borough'], addressFields: ['event_location'],
    extraWhere: "event_type NOT IN ('Sport - Youth','Sport - Adult','Theater Load in and Load Outs')",
    lookbackOverride: 1, windowForwardDays: 14, cadenceMinutes: 720, verified: true, verifiedUrl: D('data.cityofnewyork.us', 'tvpp-9vvx'), fieldSource: 'sourced',
    note: 'NYC Permitted Event Information, updated 2026-11-12, rows through 2027. No coordinates, so signals carry the city centre (data.approxLocation = true). event_name is never read (can hold a private host).',
  },
  {
    id: 'socrata-chicago-events', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: 'pk66-w54g',
    kind: 'event', subtype: 'event-permit', idField: 'park_number', idFields: ['park_number', 'reservation_start_date', 'event_type'],
    dateField: 'reservation_start_date', endDateField: 'reservation_end_date', fallbackCenter: { lat: 41.8781, lon: -87.6298 },
    titleFields: ['event_type'], textFields: ['event_type'], summaryFields: ['event_type', 'permit_status'], addressFields: ['park_facility_name'],
    extraWhere: "permit_status = 'Approved' AND (event_type like 'Permit - Event%' OR event_type like 'Venue Rental%' OR event_type like 'Permit - Media: Filming%')",
    lookbackOverride: 1, windowForwardDays: 14, cadenceMinutes: 720, verified: true, verifiedUrl: D('data.cityofchicago.org', 'pk66-w54g'), fieldSource: 'sourced',
    note: 'Chicago Park District outdoor event permits, updated 2026-11-16. No id or coordinates: the id is park_number + start + type, location is the city centre (approx). requestor_, organization and event_description are never read.',
  },
  {
    id: 'socrata-nyc-filmpermits', city: 'New York City', state: 'NY', tz: 'America/New_York', domain: 'data.cityofnewyork.us', datasetId: 'tg4x-b46p',
    kind: 'event', subtype: 'event-permit', idField: 'eventid', dateField: 'startdatetime', endDateField: 'enddatetime',
    fallbackCenter: { lat: 40.7128, lon: -74.006 },
    titleFields: ['category', 'subcategoryname'], textFields: ['category', 'eventtype'], summaryFields: ['eventtype', 'borough'], addressFields: ['parkingheld'], zipField: 'zipcode_s',
    lookbackOverride: 1, windowForwardDays: 14, cadenceMinutes: 720, verified: false, verifiedUrl: D('data.cityofnewyork.us', 'tg4x-b46p'), fieldSource: 'sourced',
    note: 'DISABLED: columns verified, but max(enteredon) is 2026-08-14 and max(startdatetime) 2026-08-17 (rowsUpdatedAt 2026-10-27 is a re-publish of old rows). NYC Permitted Event Information above carries film shoots as "Production Event".',
  },
  // Round 20 VIOL (New York HPD and rodent findings, Montgomery County MD housing code): ALL ON PROBATION, schemas unverified. See viol-datasets.ts.
  ...VIOL_SOCRATA_DATASETS,
  // Round 20 NEXT (Texas new outlets and liquor applications, LA and NYC certificates of occupancy): ALL ON PROBATION. See next-datasets.ts.
  ...NEXT_SOCRATA_DATASETS,
];

// Round 20 NEXT: the probation feeds carry their spec in next-datasets.ts; it is listed here too (one object, as for every other feed).
for (const d of NEXT_SOCRATA_DATASETS) if (d.contacts) CONTACT_SPECS[d.id] = d.contacts;
for (const d of SOCRATA_DATASETS) if (CONTACT_SPECS[d.id]) d.contacts = CONTACT_SPECS[d.id];

/**
 * Project value columns per permit feed (round 15, PLAN-2.0 1.3). Sourced: the column is already a summaryField (round 2 and 4 column
 * lists) or was read from the Dallas CSV. Austin adds the trade valuations after total_job_valuation (a trade permit often leaves the
 * total at 0): candidate columns, harmless when absent.
 */
export const PERMIT_VALUE_FIELDS: Record<string, string[]> = {
  'socrata-chicago-permits': ['reported_cost'],
  'socrata-nyc-permits': ['estimated_job_costs'],
  'socrata-sf-permits': ['estimated_cost', 'revised_cost'],
  // Review HSK G-P2-4: only the total shows as "Job value on the permit"; a trade sub-valuation is not the job value.
  'socrata-austin-permits': ['total_job_valuation'],
  'socrata-seattle-permits': ['estprojectcost'],
  'socrata-la-permits': ['valuation'],
  'socrata-dallas-permits': ['value'],
  'socrata-nola-permits': ['constrval'],
  'socrata-batonrouge-permits': ['projectvalue'],
  'socrata-norfolk-permits': ['project_cost'],
  'socrata-buffalo-permits': ['value'],
  'socrata-montgomery-permits': ['declaredvaluation'],
  'socrata-orlando-permits': ['estimated_cost'],
  'socrata-cambridge-permits': ['total_cost'],
};
for (const d of SOCRATA_DATASETS) if (PERMIT_VALUE_FIELDS[d.id]) d.valueFields = PERMIT_VALUE_FIELDS[d.id];

/**
 * Atlanta has no Socrata portal. Its ArcGIS layers are handled in arcgis-datasets.ts (see the Atlanta notes there).
 */
export const ATLANTA_NOTE = 'Atlanta is not on Socrata. See arcgis-datasets.ts.';

/** Fixed lookback for the $where window. 311 rows appear within hours; permits and inspections are date-only and publish late. */
export function lookbackDays(ds: SocrataDataset): number {
  if (ds.lookbackOverride != null) return ds.lookbackOverride;
  if (ds.subtype === '311') return 3;
  if (ds.subtype === 'business') return 14;
  if (ds.subtype === 'event-permit') return 1;
  return 7;
}

export function datasetPageUrl(ds: SocrataDataset): string {
  return `https://${ds.domain}/d/${ds.datasetId}`;
}
