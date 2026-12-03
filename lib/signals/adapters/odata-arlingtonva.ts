import { HOLLER_UA } from '@/lib/user-agent';
import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import { blockAddress, parseSocrataReport, socrataSchemaProblem, strictSiteAddress, type ParseReport } from './socrata';
import type { SocrataDataset } from './socrata-datasets';
import { readJsonBody, schemaMismatchLog, UNVERIFIED_REQUEST_TIMEOUT_MS } from '@/lib/signals/schema-check';
import { PROBATION_NOTE_PREFIX } from '@/lib/signals/probation-note';
import { quietNote } from '@/lib/signals/newest-record';
import { ARLINGTONVA_ENDPOINT, ARLINGTONVA_PERMITS_DS, ARLINGTONVA_SOURCE } from './odata-arlingtonva-config';

/**
 * Round 45: Arlington County, VIRGINIA permits (the DC metro's Northern Virginia gap), from the county's own OData API. Not to be confused
 * with `arcgis-arlington-permits`, which is Arlington, TEXAS (Dallas-Fort Worth).
 *
 * Endpoint and fields: checked live on 2026-12-03 by the round 45 commander against the official API (this sandbox cannot reach the host):
 *   https://datahub-v2.arlingtonva.us/api/Permit/Permit   OData: $top, $filter and $orderby work ($orderby on a date puts nulls first, so
 *   the window is a $filter on the date, never an order alone).
 *   Fields seen: permitNbr, permitHolderName, propertyOwnerName, permitStatusCode, permitSubTypeCode, permitDescriptionText, enteredDate,
 *   appliedDate, approveDate, issuedDate, closedDate, streetAddressText, permitValueAmt, contractorName, contractorAddressText,
 *   permitTypeCode (Commercial, Residential?, PROW), permitGroupName (Building, ...), permitTypeAliasname, latitudeCrd, longitudeCrd.
 *   NOT verified here: the OData date literal form (v4 `issuedDate ge 2026-11-26T00:00:00Z` is sent), $select, and the response envelope
 *   (`{"value": [...]}` and a bare list are both read). A refused query is logged as "schema mismatch" with the API's own words, so one run
 *   gives the fix; a refused $select is retried once without it.
 *
 * Terms: Arlington Open Data Public Use Notice ("free to share and adapt"); any use must show: "Arlington County Data API was used for this
 * purpose, but it is not endorsed or certified by Arlington County." (ARLINGTONVA_ATTRIBUTION, shown by lib/signals/source-attribution.ts
 * next to every Arlington record's source line).
 *
 * PRIVACY. propertyOwnerName and permitHolderName can be private people: they are never asked for ($select), never read and never stored
 * (the parser reads only the columns below; a sample stores the parsed row, never the raw one). contractorName is read as a business only
 * (the shared contact rules drop a person-like name). Exact street address only for a BUILDING permit (permitGroupName "Building");
 * every other group (PROW right-of-way, excavation, ...) is kept only when the shared permit classifier names a trade, and then at block
 * level, with its point rounded to about 100 m. contractorAddressText is never read.
 *
 * ON PROBATION (the convention for every new permit feed since round 19: an unverified schema writes samples only until the owner has read
 * them) and fetched only while HOLLER_ARLINGTONVA_PERMITS_ENABLED is on.
 */

export { ARLINGTONVA_SOURCE, ARLINGTONVA_ENDPOINT, ARLINGTONVA_PERMITS_DS };
export const ARLINGTONVA_ATTRIBUTION = 'Arlington County Data API was used for this purpose, but it is not endorsed or certified by Arlington County.';
const TOP = 500;

/** Round 45: the switch. OFF unless "1", "true", "on" or "yes" (any case). Server only; read at call time (like HOLLER_PHL_311_ENABLED). */
export const ARLINGTONVA_PERMITS_FLAG = 'HOLLER_ARLINGTONVA_PERMITS_ENABLED';
export function arlingtonVaPermitsEnabled(value: string | undefined = process.env.HOLLER_ARLINGTONVA_PERMITS_ENABLED): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}
const LOOKBACK_DAYS = 7;

/** The only columns ever asked for or read. No owner, holder or contractor address column. */
export const ARLINGTONVA_COLUMNS = [
  'permitNbr', 'issuedDate', 'permitGroupName', 'permitTypeCode', 'permitSubTypeCode', 'permitTypeAliasname', 'permitDescriptionText',
  'permitStatusCode', 'streetAddressText', 'permitValueAmt', 'contractorName', 'latitudeCrd', 'longitudeCrd',
] as const;

const BASE: Omit<SocrataDataset, 'contacts' | 'id'> = {
  city: 'Arlington County', state: 'VA', tz: 'America/New_York', domain: 'datahub-v2.arlingtonva.us', datasetId: 'Permit',
  countyAnchor: ARLINGTONVA_PERMITS_DS.countyAnchor,
  kind: 'permit', subtype: 'permit', idField: 'permitNbr', dateField: 'issuedDate', latField: 'latitudeCrd', lonField: 'longitudeCrd',
  titleFields: ['permitDescriptionText', 'permitSubTypeCode'],
  textFields: ['permitDescriptionText', 'permitSubTypeCode', 'permitTypeAliasname', 'permitTypeCode'],
  summaryFields: ['permitSubTypeCode', 'permitValueAmt'], valueFields: ['permitValueAmt'], statusField: 'permitStatusCode',
  addressFields: ['streetAddressText'], strictAddress: true,
  cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true, verifiedUrl: ARLINGTONVA_ENDPOINT, fieldSource: 'sourced',
};

/** A building permit: exact address, and the site as a private contact (like every permit feed). */
export const ARLINGTONVA_BUILDING: SocrataDataset = {
  ...BASE, id: ARLINGTONVA_SOURCE,
  contacts: {
    verifiedUrl: ARLINGTONVA_ENDPOINT, checkedOn: '2026-12-03', fieldStatus: 'sourced',
    site: { addressFields: ['streetAddressText'] },
    orgs: [{ role: 'contractor', nameFields: ['contractorName'] }],
  },
};

/**
 * Any other permit group (PROW, excavation, ...): block-level address (cut before parsing: the shared site rule, then the block), no
 * private site, the contractor only.
 */
export const ARLINGTONVA_OTHER: SocrataDataset = {
  ...BASE, id: ARLINGTONVA_SOURCE, strictAddress: false,
  contacts: { verifiedUrl: ARLINGTONVA_ENDPOINT, checkedOn: '2026-12-03', fieldStatus: 'sourced', orgs: [{ role: 'contractor', nameFields: ['contractorName'] }] },
};

export const isBuildingGroup = (row: Record<string, unknown>) => typeof row.permitGroupName === 'string' && row.permitGroupName.trim().toLowerCase() === 'building';

/** The OData query: issued in the window, newest first, at most TOP rows, only ARLINGTONVA_COLUMNS (unless `select` is false). */
export function buildArlingtonVaUrl(now: Date = new Date(), select = true): string {
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000);
  from.setUTCHours(0, 0, 0, 0);
  const p = new URLSearchParams();
  p.set('$filter', `issuedDate ge ${from.toISOString().replace('.000Z', 'Z')}`);
  p.set('$orderby', 'issuedDate desc');
  p.set('$top', String(TOP));
  if (select) p.set('$select', ARLINGTONVA_COLUMNS.join(','));
  return `${ARLINGTONVA_ENDPOINT}?${p.toString()}`;
}

/** The public source of one record: the same API, filtered on its permit number. */
export function arlingtonVaRecordUrl(permitNbr: string): string {
  return `${ARLINGTONVA_ENDPOINT}?${new URLSearchParams({ $filter: `permitNbr eq '${permitNbr.replace(/'/g, "''")}'` }).toString()}`;
}

/** Rows of `{ "value": [...] }` or a bare list; null for anything else. */
export function arlingtonVaRows(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object' && Array.isArray((body as { value?: unknown }).value)) return (body as { value: unknown[] }).value;
  return null;
}

/** Only the allowed columns of a row (a person column the API sends anyway is dropped before anything reads the row). */
function pick(row: unknown): Record<string, unknown> | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const out: Record<string, unknown> = {};
  for (const c of ARLINGTONVA_COLUMNS) if (c in (row as Record<string, unknown>)) out[c] = (row as Record<string, unknown>)[c];
  return out;
}

const round3 = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
};

/** Parse: building rows with the building config, every other row cut to its block first. Each item links to its own record. */
export function parseArlingtonVaReport(rows: readonly unknown[], now: Date = new Date()): ParseReport {
  const kept = rows.map(pick).filter((r): r is Record<string, unknown> => r !== null);
  const building = kept.filter(isBuildingGroup);
  const other = kept
    .filter((r) => !isBuildingGroup(r))
    .map((r) => ({ ...r, streetAddressText: blockAddress(strictSiteAddress(typeof r.streetAddressText === 'string' ? r.streetAddressText : '')), latitudeCrd: round3(r.latitudeCrd), longitudeCrd: round3(r.longitudeCrd) }));
  const a = parseSocrataReport(building, ARLINGTONVA_BUILDING, { now });
  const b = parseSocrataReport(other, ARLINGTONVA_OTHER, { now });
  // A right-of-way or excavation permit counts only when it names a SPECIFIC trade: "Excavation" alone reads as site work (general
  // contractor), which is the permit's own type, not a job for a member.
  const otherKept = b.items.filter((it) => it.categories.some((c) => c !== 'general-contractor'));
  const items: SignalInput[] = [...a.items, ...otherKept].map((it) => ({ ...it, url: arlingtonVaRecordUrl(it.externalId) }));
  return { items, rows: rows.length, shapeOk: a.shapeOk + b.shapeOk, keptOut: (a.keptOut ?? 0) + (b.keptOut ?? 0) + (b.items.length - otherKept.length) };
}

/** The API's own error words, reduced to plain characters. */
async function apiWords(res: Response): Promise<string> {
  try {
    const t = await res.text();
    return t.replace(/[^\w :.,'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
  } catch {
    return '';
  }
}

export function buildArlingtonVaAdapter(): Adapter {
  return {
    id: ARLINGTONVA_SOURCE,
    label: 'Arlington County, VA open data: building permits',
    kind: 'permit',
    cadenceMinutes: BASE.cadenceMinutes,
    probation: true,
    access: 'open-data-api',
    apiEndpoint: ARLINGTONVA_ENDPOINT,
    sourceUrl: ARLINGTONVA_ENDPOINT,
    enabled: () => arlingtonVaPermitsEnabled(),
    flag: ARLINGTONVA_PERMITS_FLAG,
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const now = ctx.now ?? new Date();
      const headers = { Accept: 'application/json', 'User-Agent': HOLLER_UA };
      try {
        let res = await ctx.fetch(buildArlingtonVaUrl(now), { headers, signal: AbortSignal.timeout(UNVERIFIED_REQUEST_TIMEOUT_MS) });
        if (res.status === 400) {
          // $select is the one query option not confirmed live: ask once more without it (the parser still reads only the allowed columns).
          const words = await apiWords(res);
          ctx.log(`${PROBATION_NOTE_PREFIX} ${ARLINGTONVA_SOURCE}: the API refused $select (${words || 'HTTP 400'}); asked again without it`);
          res = await ctx.fetch(buildArlingtonVaUrl(now, false), { headers, signal: AbortSignal.timeout(UNVERIFIED_REQUEST_TIMEOUT_MS) });
          if (res.status === 400) {
            ctx.log(`error: schema mismatch: the API refused the query; expected issuedDate (a date) and permitNbr (${ARLINGTONVA_SOURCE}: HTTP 400; ${await apiWords(res)})`);
            return [];
          }
        }
        if (!res.ok) {
          ctx.log(`error: ${ARLINGTONVA_SOURCE}: HTTP ${res.status}`);
          return [];
        }
        const read = await readJsonBody(res);
        if (!read.ok) {
          ctx.log(`error: ${ARLINGTONVA_SOURCE}: ${read.problem} (HTTP ${res.status})`);
          return [];
        }
        const rows = arlingtonVaRows(read.body);
        if (!rows) {
          ctx.log(`error: ${ARLINGTONVA_SOURCE} returned no row list, shape may have changed`);
          return [];
        }
        if (rows.length >= TOP) ctx.log(`${PROBATION_NOTE_PREFIX} row cap reached: ${rows.length} rows read (limit ${TOP}); older rows in the window were not read`);
        if (rows.length === 0) {
          ctx.log(quietNote(ARLINGTONVA_SOURCE, LOOKBACK_DAYS, 'dataset', null));
          return [];
        }
        const report = parseArlingtonVaReport(rows, now);
        if (report.items.length === 0) {
          const problem = report.shapeOk === 0 ? socrataSchemaProblem(rows, ARLINGTONVA_BUILDING) : null;
          // Column names and counts only (schema-check.ts), never a value.
          if (problem) ctx.log(schemaMismatchLog(ARLINGTONVA_SOURCE, problem, rows));
          else ctx.log(`${PROBATION_NOTE_PREFIX} ${ARLINGTONVA_SOURCE}: ${report.rows} rows read, none kept (${report.shapeOk} readable, 0 matched a trade)`);
        }
        return report.items;
      } catch (e) {
        ctx.log(`error: ${ARLINGTONVA_SOURCE}: ${e instanceof Error ? e.message : String(e)}`);
        return [];
      }
    },
  };
}

export const adapters: Adapter[] = [buildArlingtonVaAdapter()];
