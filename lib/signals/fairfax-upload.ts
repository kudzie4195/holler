import type { SignalInput } from './types';
import type { SocrataDataset } from './adapters/socrata-datasets';
import { blockAddress, parseSocrataReport, strictSiteAddress } from './adapters/socrata';
import { parseCsv, CELL_MAX } from './manual-bids/csv';
import { FAIRFAX_MAX_CHARS, FAIRFAX_MAX_ROWS } from './fairfax-upload-text';
import { isBuildingPermitType } from './building-permit-type';

/**
 * Round 48: the owner's weekly Fairfax County permit CSV (HOLLER_FAIRFAX_UPLOAD_ENABLED). Fairfax's permit map service now needs a token, so
 * the owner downloads the weekly export from the county's public permit portal (PLUS, Accela Citizen Access: search, then "Download
 * results") and uploads it on /app/owner/fairfax. Pure: text in, records or a refusal out. The page action stores the records in
 * holler_source_samples under 'upload-fairfax-permits' (ON PROBATION like every new permit source: never a member card until promoted).
 *
 * Same permit shape as the other permit sources (parseSocrataReport with a permit config): fixed permit titles and trades from the record
 * type and description, the EXACT address only for a building permit (through the shared site-address rule), any other record type at
 * BLOCK level and only when it names a specific trade (as Arlington, VA does), the contractor as a business only (the shared contact rules
 * drop a person-like name; no applicant or owner column is ever read), one record per permit number.
 *
 * Column names: the Accela export header [A: no real export has been seen here]. Each field accepts the spellings below (case and spacing
 * ignored). A file without the permit number, the date and the address columns is refused with the missing names listed.
 */

export const FAIRFAX_SOURCE = 'upload-fairfax-permits';
export const FAIRFAX_PORTAL = 'https://plus.fairfaxcounty.gov/CitizenAccess/';
export { FAIRFAX_ERROR_TEXT, FAIRFAX_MAX_CHARS, FAIRFAX_MAX_ROWS } from './fairfax-upload-text';
const FAIRFAX_CENTER = { lat: 38.8462, lon: -77.3064 };

export type FairfaxField = 'permit_number' | 'date' | 'record_type' | 'description' | 'address' | 'status' | 'contractor' | 'zip';

/** Accepted header spellings per field, compared lower-cased with spaces, underscores and dots removed. */
export const FAIRFAX_HEADERS: Record<FairfaxField, readonly string[]> = {
  permit_number: ['Record Number', 'Permit Number', 'Record ID', 'Permit #', 'Record #', 'Permit No'],
  date: ['Date Issued', 'Issued Date', 'Issue Date', 'Date', 'Opened Date', 'Date Opened'],
  record_type: ['Record Type', 'Permit Type', 'Type'],
  description: ['Description', 'Project Name', 'Work Description', 'Short Notes'],
  address: ['Address', 'Site Address', 'Location', 'Property Address'],
  status: ['Status', 'Record Status'],
  contractor: ['Contractor', 'Licensed Professional', 'Contractor Name', 'Business Name'],
  zip: ['Zip', 'Zip Code', 'ZIP'],
};
export const FAIRFAX_REQUIRED: readonly FairfaxField[] = ['permit_number', 'date', 'address'];
/** Header words that are never read, whatever else they say (applicant, owner, contact, phone, email). */
const NEVER_READ = /applicant|owner|contact|phone|e-?mail|agent/i;

const norm = (h: string) => h.toLowerCase().replace(/[\s_.]+/g, '');

/** Which column holds each field, from the header row. A person column is never mapped. */
export function mapFairfaxHeader(header: readonly string[]): { cols: Partial<Record<FairfaxField, number>>; missing: FairfaxField[] } {
  const cols: Partial<Record<FairfaxField, number>> = {};
  const names = header.map((h) => (NEVER_READ.test(h) ? '' : norm(h)));
  for (const [field, spellings] of Object.entries(FAIRFAX_HEADERS) as [FairfaxField, readonly string[]][]) {
    for (const sp of spellings) {
      const i = names.indexOf(norm(sp));
      if (i >= 0 && !Object.values(cols).includes(i)) {
        cols[field] = i;
        break;
      }
    }
  }
  return { cols, missing: FAIRFAX_REQUIRED.filter((f) => cols[f] === undefined) };
}

const BASE: Omit<SocrataDataset, 'id' | 'contacts'> = {
  city: 'Fairfax County', state: 'VA', tz: 'America/New_York', domain: 'plus.fairfaxcounty.gov', datasetId: 'weekly-export',
  countyAnchor: FAIRFAX_CENTER,
  kind: 'permit', subtype: 'permit', idField: 'permit_number', dateField: 'date', dateFormat: 'mdy',
  titleFields: ['description', 'record_type'], textFields: ['description', 'record_type'], summaryFields: ['record_type'], statusField: 'status',
  addressFields: ['address'], strictAddress: true, zipField: 'zip', zipCentroid: { near: FAIRFAX_CENTER, maxMi: 30 },
  cadenceMinutes: 10080, verified: true, probation: true, verifiedUrl: FAIRFAX_PORTAL, fieldSource: 'assumed',
};
const CONTRACTOR = { verifiedUrl: FAIRFAX_PORTAL, checkedOn: '2026-12-04', fieldStatus: 'assumed' as const, orgs: [{ role: 'contractor' as const, nameFields: ['contractor'] }] };
export const FAIRFAX_BUILDING: SocrataDataset = { ...BASE, id: FAIRFAX_SOURCE, contacts: { ...CONTRACTOR, site: { addressFields: ['address'] } } };
export const FAIRFAX_OTHER: SocrataDataset = { ...BASE, id: FAIRFAX_SOURCE, strictAddress: false, contacts: CONTRACTOR };

/**
 * A building permit (exact address allowed). Review P1: an ALLOW-list (building-permit-type.ts): the record type must name building or trade
 * work and nothing on the refusal list (complaint, violation, inspection, use, occupancy, lodging, health, alcohol, noise ...). Every other
 * record type is kept at block level only.
 */
export function isFairfaxBuilding(recordType: string): boolean {
  return isBuildingPermitType(recordType);
}

/** Review P2: a cell a spreadsheet would run as a formula (CSV injection) loses its leading = + - @ (and the spaces between them). */
export function defuseCell(v: string): string {
  return v.replace(/^[\s=+\-@]+/, '').trim();
}
/** A permit number that starts like a formula is refused, not changed (it would be a different permit). */
const FORMULA_START = /^[=+\-@]/;

/**
 * Review P2: true when the file's quoting is broken, which parseCsv would read silently wrong (every later line swallowed into one cell):
 * a quoted cell still open at the end of the file, or a closing quote followed by anything but a comma or a line end.
 */
export function hasBadQuotes(text: string): boolean {
  let quoted = false;
  let field = 0; // characters in the current field (a quote opens a field only as its first character)
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else {
          quoted = false;
          const next = text[i + 1];
          if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') return true;
        }
      }
      continue;
    }
    if (c === '"' && field === 0) quoted = true;
    else if (c === ',' || c === '\n' || c === '\r') {
      field = 0;
      continue;
    }
    field += 1;
  }
  return quoted;
}

export type FairfaxResult =
  | { ok: true; items: SignalInput[]; rows: number; kept: number; duplicates: number; noTrade: number; unreadable: number; building: number; /** Rows refused because the permit number starts with = + - or @. Counted in unreadable too. */ formulaIds: number }
  | { ok: false; error: 'empty' | 'too_big' | 'too_many_rows' | 'not_csv' | 'bad_quotes' | 'missing_columns'; missing?: string[] };

/** The address cell without a trailing ", CITY VA 22030" (the ZIP is kept apart when the file has no ZIP column). */
export function splitFairfaxAddress(raw: string): { street: string; zip: string } {
  const zip = /\b(\d{5})(?:-\d{4})?\s*$/.exec(raw)?.[1] ?? '';
  const street = raw.split(',')[0].trim();
  return { street, zip };
}

export function parseFairfaxCsv(text: string): FairfaxResult {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty' };
  if (text.length > FAIRFAX_MAX_CHARS) return { ok: false, error: 'too_big' };
  if (hasBadQuotes(text.replace(/^\uFEFF/, ''))) return { ok: false, error: 'bad_quotes' };
  const table = parseCsv(text);
  if (table.length < 2 || table[0].length < 3) return { ok: false, error: 'not_csv' };
  const { cols, missing } = mapFairfaxHeader(table[0]);
  if (missing.length) {
    const want = missing.map((f) => `${f} (${FAIRFAX_HEADERS[f].slice(0, 3).join(' / ')})`);
    return { ok: false, error: 'missing_columns', missing: want };
  }
  const body = table.slice(1);
  if (body.length > FAIRFAX_MAX_ROWS) return { ok: false, error: 'too_many_rows' };
  const cell = (r: string[], f: FairfaxField) => (cols[f] === undefined ? '' : defuseCell((r[cols[f] as number] ?? '').slice(0, CELL_MAX)));
  const seen = new Set<string>();
  let duplicates = 0;
  const building: Record<string, string>[] = [];
  const other: Record<string, string>[] = [];
  let formulaIds = 0;
  for (const r of body) {
    const rawId = cols.permit_number === undefined ? '' : (r[cols.permit_number] ?? '').trim();
    if (FORMULA_START.test(rawId)) {
      formulaIds += 1;
      continue;
    }
    // Review P2: one permit, one record, whatever the case of its number ("BLD-1" and "bld-1").
    const id = cell(r, 'permit_number').toUpperCase();
    if (id && seen.has(id)) {
      duplicates += 1;
      continue;
    }
    if (id) seen.add(id);
    const addr = splitFairfaxAddress(cell(r, 'address'));
    const row: Record<string, string> = {
      permit_number: id, date: cell(r, 'date'), record_type: cell(r, 'record_type'), description: cell(r, 'description'),
      status: cell(r, 'status'), contractor: cell(r, 'contractor'), zip: cell(r, 'zip').slice(0, 5) || addr.zip, address: addr.street,
    };
    if (isFairfaxBuilding(row.record_type)) building.push(row);
    else other.push({ ...row, address: blockAddress(strictSiteAddress(row.address)) });
  }
  const a = parseSocrataReport(building, FAIRFAX_BUILDING);
  const b = parseSocrataReport(other, FAIRFAX_OTHER);
  const otherKept = b.items.filter((it) => it.categories.some((c) => c !== 'general-contractor'));
  const items = [...a.items, ...otherKept].map((it) => ({ ...it, url: FAIRFAX_PORTAL, data: { ...(it.data ?? {}), dataset: 'weekly-export', domain: 'plus.fairfaxcounty.gov', upload: true } }));
  const readable = a.shapeOk + b.shapeOk;
  return {
    ok: true,
    items,
    rows: body.length,
    kept: items.length,
    duplicates,
    unreadable: body.length - duplicates - readable,
    formulaIds,
    noTrade: readable - items.length,
    building: a.items.length,
  };
}
