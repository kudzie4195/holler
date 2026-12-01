import { HOLLER_UA } from '@/lib/user-agent';
import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import { parseSocrataReport, type ParseReport } from './socrata';
import type { SocrataDataset } from './socrata-datasets';
import { CARTO_DATASETS, phl311Enabled, PHL_311_FLAG, type CartoDataset } from './carto-datasets';
import { actualNamesPhrase, readJsonBody, schemaMismatchLog, schemaProblem, UNVERIFIED_REQUEST_TIMEOUT_MS } from '@/lib/signals/schema-check';

/**
 * Carto SQL API adapter (Philadelphia). Thin on purpose: it builds the SQL, fetches JSON, normalises Carto's timestamps, and hands the rows
 * to the Socrata parser (parseSocrataReport) with a Socrata-shaped config, so titles, trades, privacy rules and contact extraction are the
 * same code as for every Socrata dataset. Each dataset sets its own probation flag (Adapter.probation): permits and violations are live since 2026-12-01, business licences stay on probation.
 */

const LIMIT = 1000;
const CARTO_BASE = 'https://phl.carto.com/api/v2/sql';
const UA = HOLLER_UA;

const LABEL_SUFFIX: Record<CartoDataset['subtype'], string> = {
  permit: 'building permits',
  violation: 'code violations',
  business: 'new business licenses',
  '311': '311 requests',
};

/** Round 41: the reader of each default-off switch a Carto dataset can name (CartoDataset.flag). */
const FLAG_READERS: Record<string, () => boolean> = { [PHL_311_FLAG]: () => phl311Enabled() };

/** The Socrata-shaped config the shared parser reads. Coordinates come from the SELECT's lat / lon aliases. */
export function toParseConfig(ds: CartoDataset): SocrataDataset {
  return {
    id: ds.id, city: ds.city, state: ds.state, domain: 'phl.carto.com', tz: 'UTC', datasetId: ds.table,
    kind: ds.kind, subtype: ds.subtype, idField: ds.idField, dateField: ds.dateField, latField: 'lat', lonField: 'lon',
    ...ds.parse, cadenceMinutes: ds.cadenceMinutes, verified: true, probation: ds.probation, verifiedUrl: ds.sourceUrl, fieldSource: ds.fieldSource,
  };
}

/** Start of the window: the scan's `since`, but never later than `minLookbackDays` before now. */
export function windowStart(ds: CartoDataset, since: Date, now: Date): Date {
  const floor = new Date(now.getTime() - ds.minLookbackDays * 86_400_000);
  return since.getTime() < floor.getTime() ? since : floor;
}

/** The SQL: explicit column list (never SELECT *), NOT NULL date, since, newest first, LIMIT 1000. */
export function buildCartoSql(ds: CartoDataset, since: Date, now: Date = new Date()): string {
  const from = windowStart(ds, since, now).toISOString();
  const select = [...ds.columns, 'ST_Y(the_geom) AS lat', 'ST_X(the_geom) AS lon'].join(', ');
  const where = [`${ds.dateField} IS NOT NULL`, `${ds.dateField} > '${from}'`];
  if (ds.extraWhere) where.push(`(${ds.extraWhere})`);
  return `SELECT ${select} FROM ${ds.table} WHERE ${where.join(' AND ')} ORDER BY ${ds.dateField} DESC LIMIT ${LIMIT}`;
}

export function buildCartoUrl(ds: CartoDataset, since: Date, now: Date = new Date()): string {
  return `${CARTO_BASE}?q=${encodeURIComponent(buildCartoSql(ds, since, now))}&format=json`;
}

/** Carto JSON gives "2026-11-21T22:32:57Z"; its CSV gives "2026-11-21 22:32:57+00". Both become an ISO string with a zone. */
export function normalizeCartoDate(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const t = v.trim().replace(' ', 'T');
  if (/(Z|[+-]\d{2}:\d{2})$/.test(t)) return t;
  if (/[+-]\d{2}$/.test(t)) return `${t}:00`;
  return /T\d{2}:\d{2}/.test(t) ? `${t}Z` : t;
}

export function parseCartoReport(raw: unknown, ds: CartoDataset): ParseReport {
  const rows = raw && typeof raw === 'object' && Array.isArray((raw as { rows?: unknown }).rows) ? ((raw as { rows: unknown[] }).rows) : Array.isArray(raw) ? raw : null;
  if (!rows) return { items: [], rows: 0, shapeOk: 0 };
  const prepared = rows.map((r) => {
    if (!r || typeof r !== 'object') return r;
    const row = { ...(r as Record<string, unknown>) };
    row[ds.dateField] = normalizeCartoDate(row[ds.dateField]);
    return ds.prepareRow ? ds.prepareRow(row) : row;
  });
  const report = parseSocrataReport(prepared, toParseConfig(ds));
  for (const it of report.items) it.url = ds.sourceUrl;
  return report;
}

/**
 * Round 41: what a Carto table really has. One `SELECT * FROM <table> LIMIT 0` (no row comes back, only the `fields` map), made ONLY after
 * the API refused the column list of a schema-unverified dataset. Names only. Never throws.
 */
export async function cartoColumnNames(table: string, doFetch: typeof fetch): Promise<{ names: string[] | null; why?: string }> {
  try {
    const url = `${CARTO_BASE}?q=${encodeURIComponent(`SELECT * FROM ${table} LIMIT 0`)}&format=json`;
    const res = await doFetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(UNVERIFIED_REQUEST_TIMEOUT_MS) });
    if (!res.ok) return { names: null, why: `HTTP ${res.status}` };
    const body = (await res.json()) as { fields?: unknown } | null;
    const f = body && typeof body.fields === 'object' && body.fields !== null && !Array.isArray(body.fields) ? Object.keys(body.fields as object) : [];
    const names = f.filter((n) => n !== 'the_geom_webmercator');
    return names.length ? { names } : { names: null, why: 'no column list in the answer' };
  } catch (e) {
    return { names: null, why: e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timed out' : 'the request could not be made' };
  }
}

/** The columns a dataset's SQL names (SELECT list, id, date). */
export function cartoAskedColumns(ds: CartoDataset): string[] {
  return [...new Set([...ds.columns, ds.idField, ds.dateField, 'the_geom'])];
}

/**
 * Round 41: the self-describing line for a refused column list, the Carto twin of socrata.ts socrataRefusedLine: "error: schema mismatch:
 * the portal refused the column list; expected a, b; the table now has: x, y (id: HTTP 400; <API message>)". Names only; the API's message
 * is reduced to words.
 */
export function cartoRefusedLine(ds: Pick<CartoDataset, 'id'>, columns: { names: string[] | null; why?: string }, asked: readonly string[], apiMsg: string): string {
  const missing = columns.names ? [...new Set(asked.filter((c) => c && !columns.names!.includes(c)))] : [];
  const parts = ['the portal refused the column list'];
  if (missing.length) parts.push(`expected ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? `, and ${missing.length - 20} more` : ''}`);
  const has = columns.names ? actualNamesPhrase('table', columns.names, missing) : null;
  if (has) parts.push(has);
  const tail = ['HTTP 400', apiMsg, columns.names ? '' : `column list not readable: ${columns.why ?? 'no answer'}`].filter(Boolean).join('; ');
  return `error: schema mismatch: ${parts.join('; ')} (${ds.id}: ${tail})`;
}

/** The API's own error text, reduced to plain words (column names survive; quotes and punctuation do not). */
function apiMessage(body: unknown): string {
  const e = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  const text = Array.isArray(e) ? e.map(String).join(' ') : typeof e === 'string' ? e : '';
  return text.replace(/[^\w :.,-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function parseCarto(raw: unknown, ds: CartoDataset): SignalInput[] {
  return parseCartoReport(raw, ds).items;
}

export function buildCartoAdapter(ds: CartoDataset): Adapter {
  return {
    id: ds.id,
    label: `${ds.city} open data: ${LABEL_SUFFIX[ds.subtype]}`,
    kind: ds.kind,
    cadenceMinutes: ds.cadenceMinutes,
    probation: ds.probation,
    access: 'open-data-api',
    apiEndpoint: CARTO_BASE,
    sourceUrl: ds.sourceUrl,
    ...(ds.flag ? { enabled: FLAG_READERS[ds.flag] ?? (() => false), flag: ds.flag } : {}),
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const unverified = ds.schemaUnverified === true;
      try {
        const url = buildCartoUrl(ds, ctx.since, ctx.now ?? new Date());
        const res = await ctx.fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(unverified ? UNVERIFIED_REQUEST_TIMEOUT_MS : 20000) });
        if (!res.ok) {
          if (unverified && res.status === 400) {
            // Carto answers 400 for a column the table does not have: that is the schema, said as such (column names only).
            let msg = '';
            try {
              msg = apiMessage(await res.json());
            } catch {
              /* the status is enough */
            }
            ctx.log(cartoRefusedLine(ds, await cartoColumnNames(ds.table, ctx.fetch), cartoAskedColumns(ds), msg));
          } else ctx.log(unverified ? `error: ${ds.id}: HTTP ${res.status}` : `${ds.id}: HTTP ${res.status}`);
          return [];
        }
        let body: unknown;
        if (unverified) {
          const read = await readJsonBody(res);
          if (!read.ok) {
            ctx.log(`error: ${ds.id}: ${read.problem} (HTTP ${res.status})`);
            return [];
          }
          body = read.body;
        } else body = await res.json();
        if (!body || typeof body !== 'object' || !Array.isArray((body as { rows?: unknown }).rows)) {
          ctx.log(`error: ${ds.id} returned no rows array, shape may have changed`);
          return [];
        }
        const report = parseCartoReport(body, ds);
        if (report.rows > 0 && report.items.length === 0) {
          const rows = (body as { rows: unknown[] }).rows;
          const problem =
            report.shapeOk === 0 && unverified
              ? schemaProblem(rows, { idFields: [ds.idField], dateField: ds.dateField, readsAsDate: (v) => typeof normalizeCartoDate(v) === 'string' && Number.isFinite(Date.parse(normalizeCartoDate(v) as string)) })
              : null;
          if (problem) ctx.log(schemaMismatchLog(ds.id, problem, rows));
          else if (report.shapeOk === 0) ctx.log(`error: parsed 0 of ${report.rows} rows, shape may have changed (${ds.id})`);
          else ctx.log(`${ds.id}: ${report.rows} rows, 0 matched a trade`);
        }
        return report.items;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        ctx.log(unverified ? `error: ${ds.id}: ${msg}` : `${ds.id}: ${msg}`);
        return [];
      }
    },
  };
}

export const adapters: Adapter[] = CARTO_DATASETS.map(buildCartoAdapter);
