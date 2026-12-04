import { HOLLER_UA } from '@/lib/user-agent';
import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import type { CategoryId } from '@/lib/signals/categories';
import { blockAddress, strictSiteAddress, toIso } from './socrata';
import { readJsonBody, schemaMismatchLog } from '@/lib/signals/schema-check';
import { PROBATION_NOTE_PREFIX } from '@/lib/signals/probation-note';
import { quietNote } from '@/lib/signals/newest-record';
import { parsePrice, priceBand, saleBlock, saleSummary, saleTitle } from './sales';
import { MIN_SALE_PRICE, type SaleClass } from './sales-datasets';
import { arlingtonVaRows } from './odata-arlingtonva';
import { R48_FLAGS, r48Reader } from '@/lib/signals/r48-switches';
import { ARLINGTONVA_MORE, ARLINGTONVA_SALES_SOURCE, ARLINGTONVA_STOPWORK_SOURCE } from './odata-arlingtonva-more-config';

/**
 * Round 48: two more Arlington County, VIRGINIA feeds from the county's OData API (the same host, API style and attribution rule as round 45's
 * odata-arlingtonva-permits; lib/signals/source-attribution.ts shows the county's required sentence next to every record of all three):
 *
 *   odata-arlingtonva-stop-work  "Stop Work Order and Unsafe Building Notices" [O: dataset title on catalog.data.gov]; trades general
 *                                contractor, restoration, junk removal; BLOCK-level address (a notice is not a building permit).
 *   odata-arlingtonva-sales      "Property Sale History" [O: dataset title on catalog.data.gov]; trades moving, painting, cleaning, handyman
 *                                (owner brief); block-level address, a price BAND (never the price), no buyer or seller.
 *
 * ON PROBATION, each behind its own default-off switch (HOLLER_ARLINGTONVA_STOPWORK_ENABLED, HOLLER_ARLINGTONVA_SALES_ENABLED).
 *
 * Endpoint and columns: NOT read (the shell cannot reach the host, no WebFetch). The endpoint names are [A]: the permit feed lives at
 * /api/Permit/Permit, so each source tries a short list of paths in the same style (ARLINGTONVA_MORE[].paths) and uses the first that
 * answers with a row list (a 404 costs one short request). Its columns are picked from candidate names, case-insensitive, on the first row.
 * No path answering, or no id or date column, is logged as "schema mismatch" with the paths tried or the columns seen (names only), so one
 * run gives the fix. Every request names its date column in $filter (OData v4, as the permit feed sends it, which works live since Dec 3).
 *
 * PRIVACY. The API may send owner, buyer, seller or grantee columns (no $select: the names are unknown). Each row is cut to the candidate
 * columns the moment it is read (pickColumns) and the rest is never looked at, stored or logged; no candidate is a person column. A mismatch
 * line lists column NAMES only.
 */

const TOP = 500;
const LOOKBACK_DAYS = 30;
/** Review P2: the candidate paths are probed IN PARALLEL, each within this limit, then one query: 4 s + 6 s, inside the 12 s probation cap. */
export const PROBE_TIMEOUT_MS = 4000;
const QUERY_TIMEOUT_MS = 6000;
/** A path that answered is remembered for this long (per server process), so later runs send no probe. */
const PATH_CACHE_MS = 6 * 3_600_000;
/**
 * Review P2: record links never open the raw API (its JSON can carry owner, buyer or seller columns Holler never reads). Every record and the
 * source line link to the county's open data portal, with the county's attribution next to it.
 */
export const ARLINGTON_PORTAL = 'https://data.arlingtonva.us/';
const CITY = 'Arlington County';
const STATE = 'VA';

export const STOPWORK_TRADES: readonly CategoryId[] = ['general-contractor', 'restoration', 'junk-removal'];
/** Owner brief: moving, painting, cleaning, handyman. A commercial sale: commercial cleaning and moving. */
export const ARLINGTON_SALE_TRADES: Record<SaleClass, readonly CategoryId[]> = {
  residential_single: ['moving', 'painting', 'cleaning', 'handyman'],
  condo: ['moving', 'painting', 'cleaning', 'handyman'],
  multi_family: ['moving', 'painting', 'cleaning', 'handyman'],
  commercial: ['moving', 'janitorial-commercial'],
};

/** Fixed title words (lib/signals/title-i18n.ts FIXED_KEYS says each in Spanish). */
export const STOPWORK_TITLES = { stopWork: 'stop work order', unsafe: 'unsafe building notice' } as const;

type Row = Record<string, unknown>;
type Role = 'id' | 'date' | 'type' | 'address' | 'lat' | 'lon' | 'price' | 'class' | 'parcel';

export interface ArlMoreSpec {
  id: string;
  paths: readonly string[];
  /** Candidate column names per role, tried in order (case-insensitive). */
  cols: Partial<Record<Role, readonly string[]>>;
  /** Roles a row cannot do without. */
  required: readonly Role[];
}

const s = (v: unknown) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim());
const round3 = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n !== 0 ? Math.round(n * 1000) / 1000 : null;
};

/** The row cut to the spec's candidate columns, keyed by ROLE. Every other column is dropped here, unread. */
export function pickColumns(row: unknown, spec: ArlMoreSpec): Partial<Record<Role, unknown>> | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const byLower = new Map<string, unknown>();
  for (const [k, v] of Object.entries(row as Row)) byLower.set(k.toLowerCase(), v);
  const out: Partial<Record<Role, unknown>> = {};
  for (const [role, cands] of Object.entries(spec.cols) as [Role, readonly string[]][]) {
    for (const c of cands) {
      const v = byLower.get(c.toLowerCase());
      if (v !== undefined && v !== null && v !== '') {
        out[role] = v;
        break;
      }
    }
  }
  return out;
}

/** The first candidate of a role that is a key of the row (the API's own spelling), or null. */
export function columnFor(row: unknown, spec: ArlMoreSpec, role: Role): string | null {
  if (!row || typeof row !== 'object') return null;
  const keys = Object.keys(row as Row);
  for (const c of spec.cols[role] ?? []) {
    const k = keys.find((x) => x.toLowerCase() === c.toLowerCase());
    if (k) return k;
  }
  return null;
}

const isoDay = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export function windowFilter(dateCol: string, now: Date): URLSearchParams {
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000);
  from.setUTCHours(0, 0, 0, 0);
  const p = new URLSearchParams();
  p.set('$filter', `${dateCol} ge ${isoDay(from)}`);
  p.set('$orderby', `${dateCol} desc`);
  p.set('$top', String(TOP));
  return p;
}

/** The public link of a record: the county portal (never the raw API answer, see ARLINGTON_PORTAL). */
export function recordUrl(): string {
  return ARLINGTON_PORTAL;
}

// ---- parsers ------------------------------------------------------------------------------------------------------------------------

export function stopWorkKind(type: string): keyof typeof STOPWORK_TITLES {
  return /unsafe/i.test(type) ? 'unsafe' : 'stopWork';
}

export function parseStopWork(rows: readonly unknown[]): { items: SignalInput[]; shapeOk: number } {
  const items: SignalInput[] = [];
  let shapeOk = 0;
  const seen = new Set<string>();
  for (const raw of rows) {
    const r = pickColumns(raw, ARLINGTONVA_MORE.stopWork);
    if (!r) continue;
    const id = s(r.id);
    const occurredAt = toIso(r.date, 'America/New_York');
    if (!id || !occurredAt || !/^[\w.:/-]{1,60}$/.test(id)) continue;
    shapeOk += 1;
    if (seen.has(id)) continue;
    seen.add(id);
    const kind = stopWorkKind(s(r.type));
    const block = blockAddress(strictSiteAddress(s(r.address)));
    const lat = round3(r.lat);
    const lon = round3(r.lon);
    items.push({
      source: ARLINGTONVA_STOPWORK_SOURCE,
      externalId: id,
      kind: 'civic',
      title: `Code violation in ${CITY}: ${STOPWORK_TITLES[kind]}`,
      summary: block || null,
      url: recordUrl(),
      lat: lat !== null && lon !== null ? lat : null,
      lon: lat !== null && lon !== null ? lon : null,
      city: CITY,
      state: STATE,
      categories: [...STOPWORK_TRADES],
      severity: kind === 'unsafe' ? 2 : 1,
      occurredAt,
      data: { dataset: 'StopWorkOrder', domain: 'datahub-v2.arlingtonva.us', subtype: 'violation', notice: kind },
    });
  }
  return { items, shapeOk };
}

/** A property class from the county's class or use text [A]: unknown text drops the row. */
export function arlingtonSaleClass(text: string): SaleClass | null {
  const t = text.toLowerCase();
  if (!t) return null;
  if (/vacant|land only|exempt|parking|garage only/.test(t)) return null;
  if (/condo/.test(t)) return 'condo';
  if (/commercial|office|retail|industrial|hotel|warehouse/.test(t)) return 'commercial';
  if (/apartment|multi|duplex|triplex|garden|elevator/.test(t)) return 'multi_family';
  if (/single|detached|town ?house|townhome|semi|residential|dwelling/.test(t)) return 'residential_single';
  return null;
}

export function parseSales(rows: readonly unknown[]): { items: SignalInput[]; shapeOk: number; dropped: number } {
  const items: SignalInput[] = [];
  let shapeOk = 0;
  let dropped = 0;
  const seen = new Set<string>();
  for (const raw of rows) {
    const r = pickColumns(raw, ARLINGTONVA_MORE.sales);
    if (!r) continue;
    const id = s(r.id);
    const occurredAt = toIso(r.date, 'America/New_York');
    if (!id || !occurredAt || !/^[\w.:/-]{1,60}$/.test(id)) continue;
    shapeOk += 1;
    const price = parsePrice(r.price);
    const cls = arlingtonSaleClass(s(r.class));
    const block = saleBlock(strictSiteAddress(s(r.address)));
    if (price === null || price < MIN_SALE_PRICE || !cls || !block) {
      dropped += 1;
      continue;
    }
    const externalId = `${id}:${occurredAt.slice(0, 10)}`;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const lat = round3(r.lat);
    const lon = round3(r.lon);
    items.push({
      source: ARLINGTONVA_SALES_SOURCE,
      externalId,
      kind: 'civic',
      title: saleTitle(cls, CITY, STATE),
      summary: saleSummary(cls, priceBand(price), block),
      url: recordUrl(),
      lat: lat !== null && lon !== null ? lat : null,
      lon: lat !== null && lon !== null ? lon : null,
      city: CITY,
      state: STATE,
      categories: [...ARLINGTON_SALE_TRADES[cls]],
      severity: 1,
      occurredAt,
      data: { dataset: 'SalesHistory', domain: 'datahub-v2.arlingtonva.us', subtype: 'sale', saleClass: cls, priceBand: priceBand(price) },
    });
  }
  return { items, shapeOk, dropped };
}

// ---- fetch --------------------------------------------------------------------------------------------------------------------------

async function getRows(ctx: AdapterContext, url: string, timeoutMs: number): Promise<{ ok: true; rows: unknown[] } | { ok: false; why: string; status?: number }> {
  const res = await ctx.fetch(url, { headers: { Accept: 'application/json', 'User-Agent': HOLLER_UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return { ok: false, why: `HTTP ${res.status}`, status: res.status };
  const read = await readJsonBody(res);
  if (!read.ok) return { ok: false, why: read.problem };
  const rows = arlingtonVaRows(read.body);
  return rows ? { ok: true, rows } : { ok: false, why: 'no row list' };
}

const pathCache = new Map<string, { base: string; at: number }>();
/** Tests: forget the remembered paths. */
export function resetArlingtonPathCache(): void {
  pathCache.clear();
}

/** Forget the remembered path of one source (a schema mismatch on it). */
export function forgetArlingtonPath(id: string): void {
  pathCache.delete(id);
}

/**
 * The path to read, and one row of it (its column names decide the query). All candidates are probed at once, each within `timeoutMs`, so a
 * slow but correct path can still win and a hanging host costs one probe time, not three. Review D1-3: the winner is the FIRST path in
 * candidate order whose first row has the expected id and date columns; a path answering with other columns, or with no row, never wins
 * over it and is listed with why. Only a path with a readable row is remembered. With no readable path, a path that answered an EMPTY list
 * is returned (quiet window, not remembered); otherwise the paths tried, each with why ("HTTP 404", "timeout", "rows without ...").
 */
export async function findEndpoint(ctx: AdapterContext, spec: ArlMoreSpec, timeoutMs = PROBE_TIMEOUT_MS): Promise<{ base: string; first: unknown | null } | { tried: string[] }> {
  const now = (ctx.now ?? new Date()).getTime();
  const hit = pathCache.get(spec.id);
  const paths = hit && now - hit.at < PATH_CACHE_MS ? [hit.base.replace('https://datahub-v2.arlingtonva.us', '')] : [...spec.paths];
  type Probe = { path: string; ok: true; base: string; first: unknown } | { path: string; ok: false; why: string };
  const results: Probe[] = await Promise.all(
    paths.map(async (path): Promise<Probe> => {
      const base = `https://datahub-v2.arlingtonva.us${path}`;
      try {
        const got = await getRows(ctx, `${base}?$top=1`, timeoutMs);
        return got.ok ? { path, ok: true, base, first: got.rows[0] ?? null } : { path, ok: false, why: got.why };
      } catch (e) {
        return { path, ok: false, why: e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'failed' };
      }
    }),
  );
  const readable = (r: Probe): r is Extract<Probe, { ok: true }> => r.ok && r.first !== null && !!columnFor(r.first, spec, 'id') && !!columnFor(r.first, spec, 'date');
  const win = results.find(readable);
  if (win) {
    pathCache.set(spec.id, { base: win.base, at: now });
    return { base: win.base, first: win.first };
  }
  pathCache.delete(spec.id);
  const empty = results.find((r): r is Extract<Probe, { ok: true }> => r.ok && r.first === null);
  if (empty) return { base: empty.base, first: null };
  return { tried: results.map((r) => `${r.path} (${r.ok ? 'rows without the expected id and date columns' : r.why})`) };
}

function buildAdapter(spec: ArlMoreSpec, label: string, flag: (typeof R48_FLAGS)[keyof typeof R48_FLAGS], parse: (rows: readonly unknown[]) => { items: SignalInput[]; shapeOk: number; dropped?: number }): Adapter {
  const api = `https://datahub-v2.arlingtonva.us${spec.paths[0]}`;
  return {
    id: spec.id,
    label,
    kind: 'civic',
    cadenceMinutes: 720,
    probation: true,
    access: 'open-data-api',
    apiEndpoint: api,
    sourceUrl: ARLINGTON_PORTAL,
    enabled: r48Reader(flag),
    flag,
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const now = ctx.now ?? new Date();
      try {
        const found = await findEndpoint(ctx, spec);
        if ('tried' in found) {
          ctx.log(`error: schema mismatch: no endpoint answered with readable rows; tried ${found.tried.join(', ')} (${spec.id}: check the dataset's API path in data.arlingtonva.us/data.json)`);
          return [];
        }
        if (found.first === null) {
          ctx.log(quietNote(spec.id, LOOKBACK_DAYS, 'dataset', 'none'));
          return [];
        }
        const idCol = columnFor(found.first, spec, 'id');
        const dateCol = columnFor(found.first, spec, 'date');
        if (!idCol || !dateCol) {
          forgetArlingtonPath(spec.id);
          const want = [!idCol ? `an id column (one of ${(spec.cols.id ?? []).join(', ')})` : '', !dateCol ? `a date column (one of ${(spec.cols.date ?? []).join(', ')})` : ''].filter(Boolean);
          ctx.log(schemaMismatchLog(spec.id, `expected ${want.join(' and ')}`, [found.first]));
          return [];
        }
        const got = await getRows(ctx, `${found.base}?${windowFilter(dateCol, now).toString()}`, QUERY_TIMEOUT_MS);
        if (!got.ok) {
          if (got.status === 400) forgetArlingtonPath(spec.id);
          ctx.log(got.status === 400 ? `error: schema mismatch: the API refused the date filter on ${dateCol} (${spec.id}: HTTP 400)` : `error: ${spec.id}: ${got.why}`);
          return [];
        }
        if (got.rows.length >= TOP) ctx.log(`${PROBATION_NOTE_PREFIX} row cap reached: ${got.rows.length} rows read (limit ${TOP}); older rows in the window were not read`);
        if (got.rows.length === 0) {
          ctx.log(quietNote(spec.id, LOOKBACK_DAYS, 'dataset', toIso(pickColumns(found.first, spec)?.date, 'America/New_York')));
          return [];
        }
        const report = parse(got.rows);
        if (report.items.length === 0) {
          if (report.shapeOk === 0) {
            forgetArlingtonPath(spec.id);
            ctx.log(schemaMismatchLog(spec.id, `no row has a readable ${idCol} and ${dateCol}`, got.rows));
          }
          else ctx.log(`${PROBATION_NOTE_PREFIX} ${spec.id}: ${got.rows.length} rows read, none kept (${report.shapeOk} readable${report.dropped ? `, ${report.dropped} without a price, class or block` : ''})`);
        }
        return report.items;
      } catch (e) {
        ctx.log(`error: ${spec.id}: ${e instanceof Error ? e.message : String(e)}`);
        return [];
      }
    },
  };
}

export const adapters: Adapter[] = [
  buildAdapter(ARLINGTONVA_MORE.stopWork, 'Arlington County, VA open data: stop work orders and unsafe building notices', R48_FLAGS.arlingtonVaStopWork, parseStopWork),
  buildAdapter(ARLINGTONVA_MORE.sales, 'Arlington County, VA open data: property sales', R48_FLAGS.arlingtonVaSales, parseSales),
];
