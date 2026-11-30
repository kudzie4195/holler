import type { Db } from './store';
import { isSchemaLine } from './schema-check';

/**
 * Per-source delivery health. Pure rules (computeStatus) plus the small amount of glue the scan and the admin routes share.
 * Internal only: nothing here is shown on a public page.
 */

export type SourceHealthStatus = 'healthy' | 'stale' | 'delayed' | 'degraded' | 'unavailable';

const DAY_MS = 86_400_000;

/** A source with this many failed runs in a row is unavailable. */
export const UNAVAILABLE_AFTER_FAILURES = 3;
/** A source with no successful run in this long is unavailable. */
export const UNAVAILABLE_AFTER_NO_SUCCESS_MS = 72 * 3_600_000;
/** No new record in more than this many normal gaps is delayed. */
export const DELAYED_FACTOR = 1.5;
/** No new record in more than this many normal gaps is degraded. */
export const DEGRADED_FACTOR = 3;

/**
 * Normal gap, in days, between new records for a kind of source. A source is judged against how often it normally has something
 * new, so a quiet permit office is not flagged the way a storm feed would be.
 *
 *   weather and storm feeds                      1 day   (nws, spc; also usgs, faa and bluesky, which publish all day)
 *   permits and 311                              7 days  (the city feeds named -permits and -311; also events, film permits,
 *                                                         ticketmaster and web search, which move at about the same pace)
 *   inspections, licences and violations         14 days (named -inspections, -business (licences) and -violations)
 *   federal awards                               30 days (usaspending, sam-gov; also fema declarations)
 *
 * Anything we do not recognize gets the 7 day default, so a new source is neither ignored nor flagged on day two.
 * These are conservative starting points, not measured gaps. Tune them here once a month of real rows exists.
 */
export const NORMAL_GAP_DAYS = {
  weather: 1,
  permits311: 7,
  inspections: 14,
  federal: 30,
} as const;

const EXACT_GAP_DAYS: Record<string, number> = {
  nws: NORMAL_GAP_DAYS.weather,
  spc: NORMAL_GAP_DAYS.weather,
  usgs: NORMAL_GAP_DAYS.weather,
  faa: NORMAL_GAP_DAYS.weather,
  bluesky: NORMAL_GAP_DAYS.weather,
  // Round 33 (review 2 P2-1): NWS local storm reports keep only non-thunderstorm wind damage and gusts, which can be absent for weeks in
  // quiet weather, so a month without a new row is not a break (a request that stops working is flagged by the adapter's weekly check).
  lsr: NORMAL_GAP_DAYS.federal,
  usaspending: NORMAL_GAP_DAYS.federal,
  'sam-gov': NORMAL_GAP_DAYS.federal,
  fema: NORMAL_GAP_DAYS.federal,
  ticketmaster: NORMAL_GAP_DAYS.permits311,
  'websearch-brave': NORMAL_GAP_DAYS.permits311,
  'websearch-serper': NORMAL_GAP_DAYS.permits311,
};

export function normalGapDays(source: string): number {
  const exact = EXACT_GAP_DAYS[source];
  if (exact !== undefined) return exact;
  // Agency bid pages read with Firecrawl (a few new solicitations a month, and an unchanged page returns no rows by design).
  if (/^bids-(gwinnett|rockdale|tucker|dunwoody)$/.test(source)) return NORMAL_GAP_DAYS.inspections;
  if (/-(inspections|business|violations)$/.test(source)) return NORMAL_GAP_DAYS.inspections;
  if (/-(permits|311|events|filmpermits)$/.test(source)) return NORMAL_GAP_DAYS.permits311;
  return NORMAL_GAP_DAYS.permits311;
}

export interface HealthInput {
  source: string;
  now: Date;
  lastSuccessAt: string | null;
  lastRecordAt: string | null;
  consecutiveFailures: number;
  /** Round 36 stale rule only (all optional, migration 0018 columns): last run that stored a new row, last run that parsed a row, first tracked. */
  lastNewAt?: string | null;
  lastRowsSeenAt?: string | null;
  trackedSince?: string | null;
  /** Round 36: is the stale rule on? Default: the HOLLER_STALE_SOURCE_RULE_ENABLED switch (staleRuleEnabled). */
  staleRule?: boolean;
}

// ---- stale rule (round 36, HOLLER_STALE_SOURCE_RULE_ENABLED) ------------------------------------------------------------------------

export const STALE_RULE_FLAG = 'HOLLER_STALE_SOURCE_RULE_ENABLED';
/** Stale: a daily city feed has stored no new row for more than this many days while its runs keep working. */
export const STALE_NO_NEW_DAYS = 5;
/**
 * City feeds that publish most working days. Cobb County's three permit layers publish in bursts (9 to 48 rows in 30 days, checked
 * 2026-11-19), so five quiet days there is normal and they are judged by the record-age rules only.
 */
const STALE_RULE_SOURCES = /-(permits|311)$/;
export const STALE_RULE_EXEMPT: ReadonlySet<string> = new Set([
  'arcgis-cobb-residential-permits',
  'arcgis-cobb-commercial-permits',
  'arcgis-cobb-multiunit-permits',
]);

/**
 * ON only when the switch is 1, true, on or yes (any case). Server only: the scan, the health cron and the owner sources route.
 * Off, every status is exactly what it was. On, the status column can hold 'stale', which needs migration 0041 (until it is run the
 * write falls back to 'delayed' for those rows, see recordSourceHealth).
 */
export function staleRuleEnabled(value: string | undefined = typeof process !== 'undefined' ? process.env.HOLLER_STALE_SOURCE_RULE_ENABLED : undefined): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

export function staleRuleApplies(source: string): boolean {
  return STALE_RULE_SOURCES.test(source) && !STALE_RULE_EXEMPT.has(source);
}

/**
 * The stale rule on its own: the source has parsed rows at some point, has been tracked for more than STALE_NO_NEW_DAYS, and its last
 * run that stored a new row (last_new_at, or the newest record date before 0018 fills it) is more than STALE_NO_NEW_DAYS ago. This is
 * the stall a fixed lookback window hides: the same old rows keep coming back (rows seen, none new) until the window drains.
 */
export function isStaleNoNew(i: HealthInput): boolean {
  if (!staleRuleApplies(i.source) || !i.lastRowsSeenAt) return false;
  const nowMs = i.now.getTime();
  const since = ms(i.trackedSince ?? null);
  const lastNew = ms(i.lastNewAt ?? null) ?? ms(i.lastRecordAt);
  if (since === null || lastNew === null) return false;
  const limit = STALE_NO_NEW_DAYS * DAY_MS;
  return nowMs - since > limit && nowMs - lastNew > limit;
}

function ms(iso: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/**
 * Status rules, first match wins:
 *   unavailable: 3 or more failures in a row, or no successful run in 72 hours (a source that has never succeeded and has failed fewer than 3 times is degraded, or delayed when it has not failed yet).
 *   degraded:    the last run worked, but no new record for more than 3 normal gaps.
 *   delayed:     no new record for more than 1.5 normal gaps.
 *   stale:       (only with HOLLER_STALE_SOURCE_RULE_ENABLED on) a daily city feed that has seen rows but stored nothing new for more than 5 days (isStaleNoNew).
 *   healthy:     otherwise.
 * A source that has succeeded but never returned a record is judged as delayed: it is not yet delivering anything we can show.
 * Exactly on a limit is not past it (72 hours, 1.5 gaps and 3 gaps are all "more than").
 */
export function computeStatus(i: HealthInput): SourceHealthStatus {
  const nowMs = i.now.getTime();
  const success = ms(i.lastSuccessAt);
  if (i.consecutiveFailures >= UNAVAILABLE_AFTER_FAILURES) return 'unavailable';
  if (success !== null && nowMs - success > UNAVAILABLE_AFTER_NO_SUCCESS_MS) return 'unavailable';
  if (success === null) return i.consecutiveFailures > 0 ? 'degraded' : 'delayed';
  const record = ms(i.lastRecordAt);
  if (record === null) return 'delayed';
  const gap = normalGapDays(i.source) * DAY_MS;
  const age = nowMs - record;
  if (age > DEGRADED_FACTOR * gap) return 'degraded';
  if (age > DELAYED_FACTOR * gap) return 'delayed';
  if ((i.staleRule ?? staleRuleEnabled()) && isStaleNoNew(i)) return 'stale';
  return 'healthy';
}

export interface SourceHealthRow {
  source: string;
  last_run_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  last_record_at: string | null;
  rows_seen_last_run: number;
  rows_new_last_run: number;
  consecutive_failures: number;
  status: SourceHealthStatus;
  updated_at: string;
  /** Added by migration 0018. Last run that stored at least one new signal. Absent or null until a run does after 0018. */
  last_new_at?: string | null;
  /** Added by migration 0018. Last successful run that parsed at least one row (new or not). Tells a quiet feed from an empty one. */
  last_rows_seen_at?: string | null;
  /** Added by migration 0018. When the row was first created (database default), so a brand-new source is not judged silent on day one. */
  tracked_since?: string | null;
}

export const HEALTH_ERROR_MAX = 300;

/**
 * Trim an error to a code or a short message with no row data. Takes the first line, cuts at the places database drivers put the
 * offending values ("Key (...)=(...)", "Failing row contains", DETAIL), removes JSON bodies, quoted values (object names after constraint, column and similar are kept), URL query strings and key, token and secret parameters, blanks emails and long digit runs, and caps at 300 characters.
 */
export function sanitizeHealthError(err: unknown): string | null {
  if (err === null || err === undefined || err === '') return null;
  let s = err instanceof Error ? err.message : String(err);
  s = s.split(/\r?\n/)[0] ?? '';
  s = s.replace(/(Failing row contains|Key \(|DETAIL:|details?:|\bdata:)[\s\S]*$/i, '');
  // A JSON body or object literal can hold row data: cut from the first brace.
  s = s.replace(/[{[].*$/, '[x]');
  // Quoted text is a value unless it names a database object right after a keyword ('constraint "x"', 'column "title"').
  s = s.replace(/(\b(?:constraint|column|relation|table|index|function|type|schema|policy|trigger)\s+)?("[^"]*"|'[^']*')/gi, (m, kw: string | undefined) => (kw ? m : '[x]'));
  // Secrets in URLs and messages: drop the value of key, token, secret and password style parameters, then any other query string.
  s = s.replace(/([?&;\s](?:[a-z_]*(?:key|token|secret|password|passwd|pwd|auth|sig|signature)[a-z_]*)=)[^&\s]*/gi, '$1[x]');
  s = s.replace(/(https?:\/\/[^\s?]*)\?\S*/gi, '$1?[x]');
  s = s.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[redacted]');
  s = s.replace(/\+?\d[\d\s().-]{6,}\d/g, '[redacted]');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return 'error';
  return clampHealthError(s);
}

/**
 * holler_source_health.last_error has CHECK (char_length(last_error) <= 300) (migration 0010). A row over it fails the ONE upsert that
 * carries every source, so no line may pass this cut, whatever it is. Round 37: a schema mismatch line is long (it lists the real column
 * names); its full text goes to holler_scan_runs.error (no limit) and the owner email, and here the head is kept with the closing
 * parenthesis that names the source ("... (arcgis-x: from the layer's field list; no query sent)"), so the source is never cut off.
 */
export function clampHealthError(s: string): string {
  if (s.length <= HEALTH_ERROR_MAX) return s;
  if (isSchemaLine(s)) {
    const tail = /\([^()]{1,100}\)\s*$/.exec(s)?.[0];
    if (tail && tail.length <= 110) return `${s.slice(0, HEALTH_ERROR_MAX - tail.length - 4)}... ${tail}`.slice(0, HEALTH_ERROR_MAX);
  }
  return s.slice(0, HEALTH_ERROR_MAX);
}

export interface RunOutcome {
  source: string;
  ok: boolean;
  error?: string | null;
  rowsSeen: number;
  rowsNew: number;
  /** newest occurredAt among the rows this run returned, null when none */
  latestRecordAt: string | null;
}

/** Next health row from the previous row (or none) and this run. Pure. */
export function nextHealthRow(prev: SourceHealthRow | undefined, o: RunOutcome, now: Date): SourceHealthRow {
  const nowIso = now.toISOString();
  const prevRecord = prev?.last_record_at ?? null;
  // Records dated in the future (events, scheduled work) must not make a stalled source look fresh: cap at the run time.
  const latest = o.latestRecordAt && o.latestRecordAt > nowIso ? nowIso : o.latestRecordAt;
  // Keep the newest record time ever seen: a quiet run must not move it backwards or clear it.
  const lastRecordAt = latest && (!prevRecord || latest > prevRecord) ? latest : prevRecord;
  const lastSuccessAt = o.ok ? nowIso : prev?.last_success_at ?? null;
  const failures = o.ok ? 0 : (prev?.consecutive_failures ?? 0) + 1;
  // Both carry forward unchanged unless this run did the thing. A failed run must not look like "rows seen" or "new rows".
  const lastNewAt = o.ok && o.rowsNew > 0 ? nowIso : prev?.last_new_at ?? null;
  const lastRowsSeenAt = o.ok && o.rowsSeen > 0 ? nowIso : prev?.last_rows_seen_at ?? null;
  const status = computeStatus({
    source: o.source,
    now,
    lastSuccessAt,
    lastRecordAt,
    consecutiveFailures: failures,
    lastNewAt,
    lastRowsSeenAt,
    // A brand-new row has no tracked_since yet (the database default fills it): the stale rule does not judge it.
    trackedSince: prev?.tracked_since ?? null,
  });
  return {
    source: o.source,
    last_run_at: nowIso,
    last_success_at: lastSuccessAt,
    last_error: o.ok ? null : clampHealthError(sanitizeHealthError(o.error ?? 'error') ?? 'error'),
    last_record_at: lastRecordAt,
    rows_seen_last_run: o.ok ? o.rowsSeen : 0,
    rows_new_last_run: o.ok ? o.rowsNew : 0,
    consecutive_failures: failures,
    status,
    updated_at: nowIso,
    last_new_at: lastNewAt,
    last_rows_seen_at: lastRowsSeenAt,
  };
}

const COLUMNS =
  'source, last_run_at, last_success_at, last_error, last_record_at, rows_seen_last_run, rows_new_last_run, consecutive_failures, status, updated_at';
/** Columns migration 0018 adds. Reads and writes fall back to COLUMNS-only when they are not there yet. */
export const EXTRA_HEALTH_COLUMNS = ['last_new_at', 'last_rows_seen_at', 'tracked_since'] as const;
const EXTRA_COLUMN_ERROR = /last_new_at|last_rows_seen_at|tracked_since|schema cache|column/i;
/** Round 36: the status check constraint before migration 0041 refuses 'stale'. */
const STALE_STATUS_ERROR = /status_check/i;

/** 'stale' written as 'delayed' (the nearest status the pre-0041 constraint accepts). Other rows unchanged. */
export function withoutStale<T extends { status: SourceHealthStatus }>(rows: T[]): T[] {
  return rows.map((r) => (r.status === 'stale' ? { ...r, status: 'delayed' as const } : r));
}

export async function readSourceHealth(db: Db): Promise<SourceHealthRow[]> {
  const q = (cols: string) => db.from('holler_source_health').select(cols).order('source', { ascending: true }).limit(1000);
  let res = await q(`${COLUMNS}, ${EXTRA_HEALTH_COLUMNS.join(', ')}`);
  // Before 0018 is applied the extra columns do not exist: read without them. Any other failure is a real failure.
  if (res.error && EXTRA_COLUMN_ERROR.test(res.error.message)) res = await q(COLUMNS);
  if (res.error) throw new Error(`source_health read failed: ${res.error.message}`);
  return (res.data ?? []) as unknown as SourceHealthRow[];
}

export const HEALTH_WRITE_TIMEOUT_MS = 3000;

/** Rejects after `ms` so a hanging database call cannot hold up the rest of the scan. The late result is ignored. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  p.catch(() => undefined);
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function write(db: Db, outcomes: RunOutcome[], now: Date): Promise<string | null> {
  const prev = new Map((await readSourceHealth(db)).map((r) => [r.source, r]));
  let rows = outcomes.map((o) => nextHealthRow(prev.get(o.source), o, now));
  let { error } = await db.from('holler_source_health').upsert(rows, { onConflict: 'source' });
  if (error && STALE_STATUS_ERROR.test(error.message) && rows.some((r) => r.status === 'stale')) {
    // Stale rule on before migration 0041 is run: write those rows as delayed so health recording keeps working.
    rows = withoutStale(rows);
    ({ error } = await db.from('holler_source_health').upsert(rows, { onConflict: 'source' }));
  }
  if (error && EXTRA_COLUMN_ERROR.test(error.message)) {
    // 0018 is not applied yet: write the original columns so health recording keeps working.
    const base = rows.map((r) => {
      const { last_new_at: _a, last_rows_seen_at: _b, tracked_since: _c, ...rest } = r;
      void _a; void _b; void _c;
      return rest;
    });
    ({ error } = await db.from('holler_source_health').upsert(base, { onConflict: 'source' }));
  }
  if (error && rows.length > 1) {
    // Round 37: one bad row must not fail the rest. The batch is tried again row by row (in chunks, inside the same 3 s limit); the rows
    // that still fail are counted and named, the others are written.
    const failed: string[] = [];
    let lastMessage = error.message;
    for (let i = 0; i < rows.length; i += SINGLE_WRITE_CHUNK) {
      await Promise.all(
        rows.slice(i, i + SINGLE_WRITE_CHUNK).map(async (r) => {
          const one = { ...r, last_error: r.last_error === null ? null : clampHealthError(r.last_error) };
          let res = await db.from('holler_source_health').upsert(one, { onConflict: 'source' });
          if (res.error && STALE_STATUS_ERROR.test(res.error.message) && one.status === 'stale') res = await db.from('holler_source_health').upsert({ ...one, status: 'delayed' }, { onConflict: 'source' });
          if (res.error && EXTRA_COLUMN_ERROR.test(res.error.message)) {
            const { last_new_at: _a, last_rows_seen_at: _b, tracked_since: _c, ...rest } = one;
            void _a; void _b; void _c;
            res = await db.from('holler_source_health').upsert(rest, { onConflict: 'source' });
          }
          if (res.error) {
            failed.push(r.source);
            lastMessage = res.error.message;
          }
        }),
      );
    }
    error = failed.length ? ({ message: `${failed.length} of ${rows.length} rows failed (${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ', ...' : ''}): ${lastMessage}` } as typeof error) : null;
  }
  return error ? `source_health write failed: ${sanitizeHealthError(error.message)}` : null;
}

/** Rows written at once when the batch had to be retried one by one. */
const SINGLE_WRITE_CHUNK = 10;

/**
 * Record one run's outcomes. Reads the previous rows (to carry the failure count and newest record forward), then upserts all in one
 * call. NEVER throws: a failure here must not break the scan. Returns an error string for logging, or null.
 */
export async function recordSourceHealth(db: Db, outcomes: RunOutcome[], now: Date): Promise<string | null> {
  if (!outcomes.length) return null;
  try {
    return await withTimeout(write(db, outcomes, now), HEALTH_WRITE_TIMEOUT_MS);
  } catch (e) {
    return `source_health write failed: ${sanitizeHealthError(e)}`;
  }
}

export interface SourceHealthSummary {
  counts: Record<SourceHealthStatus, number>;
  sources: Array<SourceHealthRow & { normal_gap_days: number }>;
}

/** Table rows with the status recomputed at read time, so a source that stopped being scanned still goes stale. */
export function summarizeSourceHealth(rows: SourceHealthRow[], now: Date, staleRule: boolean = staleRuleEnabled()): SourceHealthSummary {
  // The stale count is listed only while the rule is on, so the owner JSON is unchanged with the switch off.
  const counts = { healthy: 0, ...(staleRule ? { stale: 0 } : {}), delayed: 0, degraded: 0, unavailable: 0 } as Record<SourceHealthStatus, number>;
  const sources = rows.map((r) => {
    const status = computeStatus({
      source: r.source,
      now,
      lastSuccessAt: r.last_success_at,
      lastRecordAt: r.last_record_at,
      consecutiveFailures: r.consecutive_failures,
      lastNewAt: r.last_new_at ?? null,
      lastRowsSeenAt: r.last_rows_seen_at ?? null,
      trackedSince: r.tracked_since ?? null,
      staleRule,
    });
    counts[status] = (counts[status] ?? 0) + 1;
    return { ...r, status, normal_gap_days: normalGapDays(r.source) };
  });
  return { counts, sources };
}
