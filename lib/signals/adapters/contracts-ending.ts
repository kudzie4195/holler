import { HOLLER_UA } from '@/lib/user-agent';
import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import { CATEGORIES, type CategoryId } from '@/lib/signals/categories';
import { cleanBusinessName } from '@/lib/contacts/trade-name';
import { readJsonBody, schemaMismatchLog, UNVERIFIED_REQUEST_TIMEOUT_MS } from '@/lib/signals/schema-check';
import { PROBATION_NOTE_PREFIX } from '@/lib/signals/probation-note';
import { R48_FLAGS, r48Reader } from '@/lib/signals/r48-switches';
import { CHICAGO_CONTRACTS_DS, CONTRACT_WINDOW, NYC_CONTRACTS_DS } from './contracts-ending-config';

/**
 * Round 48 "Work coming": city service contracts that END in the next 30 to 180 days. A city service contract (mowing, janitorial, HVAC
 * service, pest, snow, painting, roofing) usually goes back out to bid near its end, so its end date is a heads-up for a business that does
 * that work. The card says only that: "contract ends <date>, the work usually goes back out to bid". It never promises a win.
 *
 *   contracts-chicago-ending  City of Chicago "Contracts" (data.cityofchicago.org rsxa-ify5) [O: dataset id from the owner brief]. Columns [A]:
 *                             purchase_order_contract_number, revision_number, purchase_order_description, contract_type, department,
 *                             vendor_name, start_date, end_date, award_amount. Socrata $select names only these.
 *   contracts-nyc-ending      Checkbook NYC (the Comptroller's open spending site) public API, POST of an XML request for active expense
 *                             contracts by end date [A: request and response element names, from memory of the Checkbook API page]. NYC Open
 *                             Data's "Recent Contract Awards" was not used: its start and end dates are the City Record notice window, not the
 *                             contract term [A].
 *   Philadelphia              SKIPPED: no free machine-readable dataset of city contracts WITH end dates was found from here (the city's
 *                             contract listings are search pages; OpenDataPhilly's contract files could not be read without WebFetch).
 *
 * ON PROBATION, each behind its own default-off switch. Only service contracts whose description names one of the trades below are kept.
 * PRIVACY: the vendor is a business (city contractor); its name is printed only when it passes the licence name rule (a bare personal name
 * never prints). No vendor address, contact or person column is ever asked for. Contracts have no site: no address and no point; the card
 * belongs to the city (city and state, placed at the city centre, flagged approximate).
 */

/** Service words to trades. First match gives the label; every match adds its trades. Fixed, tested. */
export const CONTRACT_TRADE_RULES: ReadonlyArray<{ re: RegExp; add: readonly CategoryId[] }> = [
  { re: /\bjanitor|\bcustodial|\bcleaning services?\b|\bbuilding cleaning|\bwindow (?:washing|cleaning)|\bpressure wash|\bpower wash/i, add: ['janitorial-commercial'] },
  { re: /\blandscap|\bmowing\b|\bgrounds (?:keeping|maintenance)|\bturf\b|\blawn\b/i, add: ['landscaping', 'lawn-care'] },
  { re: /\bsnow\b|\bice (?:removal|control)|\bde-?icing\b|\bsalt(?:ing)? services?/i, add: ['snow-removal'] },
  { re: /\bhvac\b|\bheating\b|\bair[- ]condition|\bboiler|\bchiller|\bmechanical (?:maintenance|services?)/i, add: ['hvac'] },
  { re: /\bpest\b|\bextermina|\brodent|\bintegrated pest/i, add: ['pest-control'] },
  { re: /\bpainting\b|\bpaint services?/i, add: ['painting'] },
  { re: /\broof(?:ing)?\b/i, add: ['roofing'] },
];
/** Not a service contract for these trades even when a word matches (supplies, equipment, software, consulting). */
export const CONTRACT_NOT_SERVICE = /\bsuppl(?:y|ies)\b|\bequipment\b|\bsoftware\b|\bconsult|\bvehicles?\b|\bchemicals?\b|\bsalt (?:purchase|supply)|\brock salt\b|\bparts\b|\bdesign services/i;

export function contractTrades(text: string): { categories: CategoryId[]; label: string } | null {
  if (!text || CONTRACT_NOT_SERVICE.test(text)) return null;
  const set = new Set<CategoryId>();
  let label: string | null = null;
  for (const r of CONTRACT_TRADE_RULES) {
    if (r.re.test(text)) {
      r.add.forEach((c) => set.add(c));
      label ??= CATEGORIES.find((c) => c.id === r.add[0])?.label ?? null;
    }
  }
  return set.size && label ? { categories: [...set], label } : null;
}

/** "City contract ending in Chicago: Landscaping" (lib/signals/title-i18n.ts says it in Spanish). */
export function contractTitle(city: string, tradeLabel: string): string {
  return `City contract ending in ${city}: ${tradeLabel}`;
}

export const CONTRACT_REBID_PART = 'the work usually goes back out to bid';

/** "contract ends 2027-03-31 | the work usually goes back out to bid | vendor: ACME GROUNDS INC" (summary-i18n.ts says each part in Spanish). */
export function contractSummary(endDay: string, vendor: string | null): string {
  return [`contract ends ${endDay}`, CONTRACT_REBID_PART, ...(vendor ? [`vendor: ${vendor}`] : [])].join(' | ');
}

const s = (v: unknown) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim());
const day = (v: unknown): string | null => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s(v));
  return m && Number.isFinite(Date.parse(`${m[1]}T00:00:00Z`)) ? m[1] : null;
};

/** The window the end date must fall in, as yyyy-mm-dd days. */
export function contractWindow(now: Date): { from: string; to: string } {
  const d = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString().slice(0, 10);
  return { from: d(CONTRACT_WINDOW.minDays), to: d(CONTRACT_WINDOW.maxDays) };
}

export interface ContractRow {
  id: string;
  description: string;
  vendor: string;
  start: string | null;
  end: string | null;
}

/** Rows to records. Only an end date inside the window, a service description that names a trade, one record per contract. */
export function contractRecords(rows: readonly ContractRow[], ds: { id: string; city: string; state: string; center: { lat: number; lon: number }; recordUrl: (id: string) => string }, now: Date): { items: SignalInput[]; shapeOk: number } {
  const w = contractWindow(now);
  const out = new Map<string, SignalInput>();
  let shapeOk = 0;
  for (const r of rows) {
    if (!r.id || !r.end || !/^[\w.:/-]{1,60}$/.test(r.id)) continue;
    shapeOk += 1;
    if (r.end < w.from || r.end > w.to) continue;
    const trades = contractTrades(r.description);
    if (!trades) continue;
    const vendor = cleanBusinessName(r.vendor);
    out.set(r.id, {
      source: ds.id,
      externalId: r.id,
      kind: 'contract',
      title: contractTitle(ds.city, trades.label),
      summary: contractSummary(r.end, vendor),
      url: ds.recordUrl(r.id),
      lat: ds.center.lat,
      lon: ds.center.lon,
      city: ds.city,
      state: ds.state,
      categories: trades.categories,
      severity: 1,
      // Review P2: the card's date is the day Holler read the contract (the end date is a future date, kept in expiresAt and data.endsOn);
      // a contract with no start date is kept like any other.
      occurredAt: now.toISOString(),
      expiresAt: `${r.end}T23:59:59.000Z`,
      // Review P2: the city is the buyer, not a job site: matched with the reach of a city bid (data.loc 'approx', approx-location.ts).
      data: { subtype: 'contract-ending', endsOn: r.end, ...(r.start ? { startedOn: r.start } : {}), loc: 'approx', approxLocation: true, ...(vendor ? { vendor } : {}) },
    });
  }
  return { items: [...out.values()], shapeOk };
}

// ---- Chicago (Socrata) --------------------------------------------------------------------------------------------------------------

export const CHICAGO_CONTRACT_COLUMNS = ['purchase_order_contract_number', 'revision_number', 'purchase_order_description', 'contract_type', 'department', 'vendor_name', 'start_date', 'end_date'] as const;
/**
 * Review D1-2: the window read is capped so every revision read fits the 12 s probation budget with room: 600 contracts at most, read back in
 * batches of REVISION_BATCH (so at most 3 batches, all at once), each request with its own short timeout (4 s window + 5 s revisions).
 */
export const CHI_LIMIT = 600;
const WINDOW_TIMEOUT_MS = 4000;
const REVISION_TIMEOUT_MS = 5000;
/** Most revision requests in flight at once. */
export const REVISION_PARALLEL = 3;
/** Most rows one revision answer may hold; an answer that fills it is cut, and its last contract is dropped (fail closed). */
export const REVISION_LIMIT = 5000;

export function buildChicagoContractsQuery(now: Date): URLSearchParams {
  const w = contractWindow(now);
  const p = new URLSearchParams();
  p.set('$select', CHICAGO_CONTRACT_COLUMNS.join(','));
  p.set('$where', `end_date >= '${w.from}T00:00:00' AND end_date <= '${w.to}T23:59:59'`);
  p.set('$order', 'end_date ASC, purchase_order_contract_number');
  p.set('$limit', String(CHI_LIMIT));
  return p;
}

const CONTRACT_NO_RE = /^[\w.-]{1,40}$/;
export const REVISION_BATCH = 200;

/**
 * Review P2: the window query finds contracts with SOME revision ending in the window; a later revision may have moved the end date out
 * of it. This second query reads EVERY revision of those contracts, so the highest revision is picked first and the window applied after
 * (contractRecords). Null when no id is safe to put in SoQL.
 */
export function buildChicagoRevisionsQuery(ids: readonly string[]): URLSearchParams | null {
  const safe = [...new Set(ids)].filter((id) => CONTRACT_NO_RE.test(id));
  if (!safe.length) return null;
  const p = new URLSearchParams();
  p.set('$select', CHICAGO_CONTRACT_COLUMNS.join(','));
  p.set('$where', `purchase_order_contract_number in (${safe.map((id) => `'${id}'`).join(',')})`);
  p.set('$order', 'purchase_order_contract_number, revision_number');
  p.set('$limit', String(REVISION_LIMIT));
  return p;
}

/** Runs `fn` over `items` with at most `limit` in flight; results in input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type RevisionAnswer = { ok: true; rows: unknown[]; cut: boolean } | { ok: false; why: string };

/**
 * Every revision of these contracts. Review D1-2: an answer that fills REVISION_LIMIT may be cut inside its last contract (rows come ordered
 * by contract, then revision, so the cut loses that contract's latest revisions): that contract's rows are dropped, never shown stale.
 */
export async function readRevisions(ctx: AdapterContext, endpoint: string, ids: readonly string[]): Promise<RevisionAnswer> {
  const q = buildChicagoRevisionsQuery(ids);
  if (!q) return { ok: true, rows: [], cut: false };
  try {
    const rr = await ctx.fetch(`${endpoint}?${q.toString()}`, { headers: { Accept: 'application/json', 'User-Agent': HOLLER_UA }, signal: AbortSignal.timeout(REVISION_TIMEOUT_MS) });
    if (!rr.ok) return { ok: false, why: `HTTP ${rr.status}` };
    const rb = await readJsonBody(rr);
    if (!rb.ok || !Array.isArray(rb.body)) return { ok: false, why: 'not a row list' };
    if (rb.body.length < REVISION_LIMIT) return { ok: true, rows: rb.body, cut: false };
    const last = s((rb.body[rb.body.length - 1] as Record<string, unknown> | null)?.purchase_order_contract_number);
    return { ok: true, rows: rb.body.filter((r) => s((r as Record<string, unknown> | null)?.purchase_order_contract_number) !== last), cut: true };
  } catch (e) {
    return { ok: false, why: e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'failed' };
  }
}

/** Chicago rows to contract rows: the highest revision of each contract wins (a later revision can move the end date). */
export function chicagoRows(body: unknown): ContractRow[] | null {
  if (!Array.isArray(body)) return null;
  const best = new Map<string, { rev: number; row: ContractRow }>();
  for (const raw of body) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = s(r.purchase_order_contract_number);
    const rev = Number(s(r.revision_number) || '0');
    const row: ContractRow = { id, description: [s(r.purchase_order_description), s(r.contract_type)].filter(Boolean).join(' | '), vendor: s(r.vendor_name), start: day(r.start_date), end: day(r.end_date) };
    const prev = best.get(id);
    if (!prev || (Number.isFinite(rev) ? rev : 0) >= prev.rev) best.set(id, { rev: Number.isFinite(rev) ? rev : 0, row });
  }
  return [...best.values()].map((b) => b.row);
}

function buildChicagoAdapter(): Adapter {
  const ds = CHICAGO_CONTRACTS_DS;
  return {
    id: ds.id,
    label: 'Chicago open data: city contracts ending soon',
    kind: 'contract',
    cadenceMinutes: 1440,
    probation: true,
    access: 'open-data-api',
    apiEndpoint: ds.endpoint,
    sourceUrl: ds.pageUrl,
    enabled: r48Reader(R48_FLAGS.chicagoContracts),
    flag: R48_FLAGS.chicagoContracts,
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const now = ctx.now ?? new Date();
      try {
        const res = await ctx.fetch(`${ds.endpoint}?${buildChicagoContractsQuery(now).toString()}`, { headers: { Accept: 'application/json', 'User-Agent': HOLLER_UA }, signal: AbortSignal.timeout(WINDOW_TIMEOUT_MS) });
        if (res.status === 400) {
          ctx.log(`error: schema mismatch: the portal refused the query; expected ${CHICAGO_CONTRACT_COLUMNS.join(', ')} (${ds.id}: HTTP 400)`);
          return [];
        }
        if (!res.ok) {
          ctx.log(`error: ${ds.id}: HTTP ${res.status}`);
          return [];
        }
        const read = await readJsonBody(res);
        if (!read.ok) {
          ctx.log(`error: ${ds.id}: ${read.problem} (HTTP ${res.status})`);
          return [];
        }
        if (!Array.isArray(read.body)) {
          ctx.log(`error: ${ds.id} returned no row list, shape may have changed`);
          return [];
        }
        if (read.body.length >= CHI_LIMIT) ctx.log(`${PROBATION_NOTE_PREFIX} row cap reached: ${CHI_LIMIT} rows read; later end dates in the window were not read`);
        // Review P2: every revision of each contract found, so the highest revision decides the end date before the window is applied.
        // Review D1-2: only contracts whose revisions were read in full count; the window rows themselves never make a card.
        const ids = [...new Set(read.body.map((r) => s((r as Record<string, unknown> | null)?.purchase_order_contract_number)).filter((id) => CONTRACT_NO_RE.test(id)))];
        if (!ids.length) {
          if (read.body.length) ctx.log(`${PROBATION_NOTE_PREFIX} ${ds.id}: ${read.body.length} rows read, none with a readable contract number`);
          return [];
        }
        const batches: string[][] = [];
        for (let i = 0; i < ids.length; i += REVISION_BATCH) batches.push(ids.slice(i, i + REVISION_BATCH));
        const answers = await mapLimit(batches, REVISION_PARALLEL, (b) => readRevisions(ctx, ds.endpoint, b));
        const failed = answers.find((a) => !a.ok);
        if (failed && !failed.ok) {
          // Without every revision an end date could be stale: nothing is kept this run.
          ctx.log(`error: ${ds.id}: the revisions of the contracts found could not be read (${failed.why}); nothing kept this run`);
          return [];
        }
        const all = answers.flatMap((a) => (a.ok ? a.rows : []));
        const cut = answers.filter((a) => a.ok && a.cut).length;
        if (cut) ctx.log(`${PROBATION_NOTE_PREFIX} ${ds.id}: ${cut} revision answer(s) hit ${REVISION_LIMIT} rows; the last contract of each was left out`);
        const rows = chicagoRows(all) ?? [];
        const report = contractRecords(rows, { ...ds, recordUrl: (id) => `${ds.endpoint}?purchase_order_contract_number=${encodeURIComponent(id)}` }, now);
        if (rows.length > 0 && report.shapeOk === 0) ctx.log(schemaMismatchLog(ds.id, 'expected purchase_order_contract_number and end_date', read.body as unknown[]));
        else if (rows.length > 0 && report.items.length === 0) ctx.log(`${PROBATION_NOTE_PREFIX} ${ds.id}: ${rows.length} contracts end in the window, none is a service contract for a Holler trade`);
        return report.items;
      } catch (e) {
        ctx.log(`error: ${ds.id}: ${e instanceof Error ? e.message : String(e)}`);
        return [];
      }
    },
  };
}

// ---- New York City (Checkbook NYC API) ----------------------------------------------------------------------------------------------

/** Every response column asked for [A]. No vendor address or contact column. */
export const CHECKBOOK_COLUMNS = ['contract_id', 'prime_vendor', 'purpose', 'agency', 'start_date', 'end_date'] as const;
const NYC_MAX = 1000;

export function buildCheckbookRequest(now: Date): string {
  const w = contractWindow(now);
  const crit = (name: string, value: string) => `<criteria><name>${name}</name><type>value</type><value>${value}</value></criteria>`;
  return [
    '<request>',
    '<type_of_data>Contracts</type_of_data>',
    '<records_from>1</records_from>',
    `<max_records>${NYC_MAX}</max_records>`,
    '<search_criteria>',
    crit('status', 'active'),
    crit('category', 'expense'),
    `<criteria><name>end_date</name><type>range</type><start>${w.from}</start><end>${w.to}</end></criteria>`,
    '</search_criteria>',
    `<response_columns>${CHECKBOOK_COLUMNS.map((c) => `<column>${c}</column>`).join('')}</response_columns>`,
    '</request>',
  ].join('');
}

const XML_ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (v: string) => v.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => XML_ENT[e]).trim();
const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unxml(m[1]) : '';
};

/** The response's transactions (one per contract), or the API's own error words. Plain regex reading: the element names are fixed. */
export function checkbookRows(xml: string): { rows: ContractRow[] } | { error: string } {
  if (!/<response[\s>]/.test(xml)) return { error: 'response was not Checkbook XML' };
  const status = tag(xml, 'result');
  if (status && !/^success$/i.test(status)) return { error: `the API answered ${status.slice(0, 40)}${tag(xml, 'description') ? `: ${tag(xml, 'description').slice(0, 100)}` : ''}` };
  const rows: ContractRow[] = [];
  for (const m of xml.matchAll(/<transaction>([\s\S]*?)<\/transaction>/g)) {
    const t = m[1];
    rows.push({ id: tag(t, 'contract_id'), description: tag(t, 'purpose'), vendor: tag(t, 'prime_vendor'), start: day(tag(t, 'start_date')), end: day(tag(t, 'end_date')) });
  }
  return { rows };
}

function buildNycAdapter(): Adapter {
  const ds = NYC_CONTRACTS_DS;
  return {
    id: ds.id,
    label: 'Checkbook NYC: city contracts ending soon',
    kind: 'contract',
    cadenceMinutes: 1440,
    probation: true,
    access: 'open-data-api',
    apiEndpoint: ds.endpoint,
    sourceUrl: ds.pageUrl,
    enabled: r48Reader(R48_FLAGS.nycContracts),
    flag: R48_FLAGS.nycContracts,
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const now = ctx.now ?? new Date();
      try {
        const res = await ctx.fetch(ds.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/xml', Accept: 'application/xml', 'User-Agent': HOLLER_UA },
          body: buildCheckbookRequest(now),
          signal: AbortSignal.timeout(UNVERIFIED_REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) {
          ctx.log(`error: ${ds.id}: HTTP ${res.status}`);
          return [];
        }
        const text = await res.text();
        const got = checkbookRows(text);
        if ('error' in got) {
          ctx.log(`error: schema mismatch: ${got.error}; expected transactions with ${CHECKBOOK_COLUMNS.join(', ')} (${ds.id})`);
          return [];
        }
        if (got.rows.length >= NYC_MAX) ctx.log(`${PROBATION_NOTE_PREFIX} row cap reached: ${NYC_MAX} contracts read; others in the window were not read`);
        const report = contractRecords(got.rows, { ...ds, recordUrl: (id) => `${ds.pageUrl}contracts_landing/contract/${encodeURIComponent(id)}` }, now);
        if (got.rows.length > 0 && report.shapeOk === 0) ctx.log(`error: schema mismatch: no transaction has a readable contract_id and end_date (${ds.id}: ${got.rows.length} transactions)`);
        else if (got.rows.length > 0 && report.items.length === 0) ctx.log(`${PROBATION_NOTE_PREFIX} ${ds.id}: ${got.rows.length} contracts end in the window, none is a service contract for a Holler trade`);
        return report.items;
      } catch (e) {
        ctx.log(`error: ${ds.id}: ${e instanceof Error ? e.message : String(e)}`);
        return [];
      }
    },
  };
}

export const adapters: Adapter[] = [buildChicagoAdapter(), buildNycAdapter()];
