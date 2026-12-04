import type { SocrataDataset } from './socrata-datasets';

/**
 * WORK COMING (Dec 2026): city contracts that are about to end, so the work will be bid again. Subtype 'contract-expiry', kind 'contract'
 * (data.subtype 'contract-expiry', never 'bid': bid-sources.ts rules do not apply). EVERY entry is ON PROBATION: rows go to
 * holler_source_samples only, never to a member, a card, an email, a public page or a count, until the owner has read real samples
 * (GET /api/admin/coverage-probe?source=<id>) and promoted it.
 *
 * Query shape (socrata.ts buildSocrataQuery): `dateField` is the contract END date. lookbackOverride 0 + windowForwardDays N gives
 * "ends between now and now + N days"; orderAsc reads the soonest-ending first. occurredAt is therefore a FUTURE date (as event permits).
 *
 * Privacy: no vendor, vendor id, vendor address or award column is ever requested (selectOnly allow-list). The incumbent is a company,
 * but naming who holds a contract is a promotion decision, not a probation one. Contracts have no site: rows sit at the city centre,
 * flagged approxLocation.
 */

const D = (domain: string, id: string) => `https://${domain}/api/views/${id}.json`;

/**
 * Chicago "Contracts" (rsxa-ify5). Columns read from the portal metadata 2026-12-04 (sourced): purchase_order_description,
 * purchase_order_contract_number, revision_number, specification_number, contract_type, start_date, end_date, approval_date, department,
 * vendor_name, vendor_id, address_1, address_2, city, state, zip, award_amount (number), procurement_type, contract_pdf (url).
 *
 * Volume (2026-12-04, end_date in the next ~9 months): 2,145 rows, of which 817 DELEGATE AGENCY and 716 COMPTROLLER-OTHER (grants and social
 * service agreements) and 136 ARCH/ENGINEERING master agreements. The allow-list below keeps the field-work types: about 196 rows, one page.
 * One row per REVISION: the contract number is the id, so the first row read wins (same end date in every sample seen).
 */
export const CHICAGO_WORK_CONTRACT_TYPES = [
  'WORK SERVICES / FACILITIES MAINT.',
  'WORK SERVICES-SMALL ORDERS',
  'WORK SERV-AVIATION',
  'CONSTRUCTION-GENERAL',
  'CONSTRUCTION SERVICES',
  'CONSTRUCTION-LARGE $3MILLIONorABOVE',
  'DEMOLITION',
  'JOC',
] as const;

const CHICAGO_CENTRE = { lat: 41.8781, lon: -87.6298 } as const;

export const WORK_COMING_SOCRATA_DATASETS: SocrataDataset[] = [
  {
    id: 'socrata-chicago-contracts-ending', city: 'Chicago', state: 'IL', tz: 'America/Chicago', domain: 'data.cityofchicago.org', datasetId: 'rsxa-ify5',
    kind: 'contract', subtype: 'contract-expiry',
    idField: 'purchase_order_contract_number', dateField: 'end_date', endDateField: 'end_date',
    fallbackCenter: CHICAGO_CENTRE,
    titleFields: ['purchase_order_description'], textFields: ['purchase_order_description'], summaryFields: ['department'],
    selectOnly: true,
    extraWhere: `contract_type in (${CHICAGO_WORK_CONTRACT_TYPES.map((t) => `'${t}'`).join(',')})`,
    lookbackOverride: 0, windowForwardDays: 270, orderAsc: true, maxPages: 1, cadenceMinutes: 720,
    verified: true, probation: true, verifiedUrl: D('data.cityofchicago.org', 'rsxa-ify5'), fieldSource: 'sourced',
    windowCountWhy: 'none is a field-work contract type (most are delegate agency, grant or engineering agreements)',
    note: 'ON PROBATION (Work Coming). Chicago Contracts, rowsUpdatedAt 2026-12 (fresh). Contracts ending in the next 270 days, field-work contract types only; trade from the description keywords (categories.ts). No vendor or award column requested.',
  },
];

export const WORK_COMING_SOURCE_IDS: readonly string[] = WORK_COMING_SOCRATA_DATASETS.map((d) => d.id);
