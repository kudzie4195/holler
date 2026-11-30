/**
 * Round 19 coverage: the schema check for feeds whose column names were never read from the portal itself (COVERAGE-research.md tags
 * [3P] and [A]). Pure, no I/O. When a feed answers with rows but none of them has the id or the date column the config expects, or
 * the date column holds nothing that reads as a date, the adapter logs ONE line starting "error: schema mismatch: ...". run.ts turns an
 * empty run with an error-looking log into an error on that source (holler_scan_runs.error, holler_source_health.last_error), which is
 * what GET /api/admin/sources shows the owner. The line names column names only, never a value from a row.
 */

export const SCHEMA_MISMATCH = 'schema mismatch';

/** Column names present in at least one row (rows that are not objects are ignored). Sorted. */
export function columnsSeen(rows: readonly unknown[]): string[] {
  const set = new Set<string>();
  for (const r of rows) if (r && typeof r === 'object' && !Array.isArray(r)) for (const k of Object.keys(r)) set.add(k);
  return [...set].sort();
}

/** Expected columns that no row has (a column that is null in every row counts as present: the key is there). */
export function missingColumns(rows: readonly unknown[], expected: readonly string[]): string[] {
  const seen = new Set(columnsSeen(rows));
  return [...new Set(expected.filter(Boolean))].filter((c) => !seen.has(c));
}

export interface SchemaExpectation {
  /** The id column, or every column of a composite id. */
  idFields: readonly string[];
  dateField: string;
  /** True when the raw value of the date column can be read as a date (the adapter's own parser). */
  readsAsDate: (v: unknown) => boolean;
}

/**
 * Null when the rows fit, else the problem in a few words ("expected ISSUEDATE", "issued_date is not readable as a date"). Only called
 * when rows came back and none parsed, so a quiet day is never a mismatch. Column names only.
 */
export function schemaProblem(rows: readonly unknown[], exp: SchemaExpectation): string | null {
  const objects = rows.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r));
  if (objects.length === 0) return null;
  const missing = missingColumns(objects, [...exp.idFields, exp.dateField]);
  if (missing.length) return `expected ${missing.join(', ')}`;
  const dated = objects.filter((r) => r[exp.dateField] != null && r[exp.dateField] !== '');
  if (dated.length > 0 && !dated.some((r) => exp.readsAsDate(r[exp.dateField]))) return `${exp.dateField} is not readable as a date`;
  return null;
}

/** The log line: column names and counts only (no row value, no URL). At most SCHEMA_NAMES_CAP (60) column names are listed. */
export function schemaMismatchLog(sourceId: string, problem: string, rows: readonly unknown[]): string {
  const cols = columnsSeen(rows);
  const list: string[] = [];
  let chars = 0;
  for (const c of cols) {
    if (list.length >= SCHEMA_NAMES_CAP || (list.length > 0 && chars + c.length + 2 > SCHEMA_NAMES_CHARS)) break;
    list.push(c);
    chars += c.length + 2;
  }
  const shown = list.join(', ') + (cols.length > list.length ? `, and ${cols.length - list.length} more` : '');
  return `error: ${SCHEMA_MISMATCH}: ${problem} (${sourceId}: 0 of ${rows.length} rows parsed; columns seen: ${shown || 'none'})`;
}

/** Most column names a mismatch line lists (round 37): enough to see a rename, short enough for one email line. */
export const SCHEMA_NAMES_CAP = 60;

/** Longest a stored error that lists column names may be (run.ts, health.ts and the owner email keep these lines whole up to this). */
export const SCHEMA_ERROR_MAX = 1600;

/**
 * Most characters of column names one phrase lists (round 37 review). 60 names of 64 characters would be 3,900 characters and push the
 * closing "(source-id: ...)" past SCHEMA_ERROR_MAX, so the list also stops by length; the rest is counted ("and N more").
 */
export const SCHEMA_NAMES_CHARS = 800;

/** A column name is an identifier: letters, digits, underscore, dot, colon (system columns), hyphen, space. Anything else is dropped, so a value can never ride along. */
const NAME_OK = /^[A-Za-z_:][\w .:-]{0,63}$/;

/** The plain names among `names` (an upstream key that is not an identifier is dropped), at most `cap`. For any name that reaches an error line. */
export function plainNames(names: Iterable<string>, cap = 8): string[] {
  return [...names].map((n) => String(n ?? '').trim()).filter((n) => NAME_OK.test(n)).slice(0, cap);
}

/**
 * "the layer now has: A, B, C" / "the dataset now has: ...": the ACTUAL column names (names only, never a value), those that look like a missing column first, then sorted, at most
 * SCHEMA_NAMES_CAP of them with "and N more" after the last. Null when there are no usable names (the line then says nothing about them).
 */
export function actualNamesPhrase(kind: string, names: Iterable<string> | null | undefined, like: readonly string[] = []): string | null {
  if (!names) return null;
  const clean = [...new Set([...names].map((n) => String(n ?? '').trim()).filter((n) => NAME_OK.test(n)))];
  if (clean.length === 0) return null;
  // With more names than fit, the ones that look like a missing column ("ISSUDATE" ~ "ISSUE_DATE", "ID" ~ "PERMIT_ID") come first.
  const tokens = [...new Set(like.flatMap((c) => c.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3)))];
  const near = (n: string) => tokens.length > 0 && tokens.some((t) => n.toLowerCase().includes(t));
  clean.sort((a, b) => Number(near(b)) - Number(near(a)) || a.localeCompare(b));
  const list: string[] = [];
  let chars = 0;
  for (const n of clean) {
    if (list.length >= SCHEMA_NAMES_CAP || (list.length > 0 && chars + n.length + 2 > SCHEMA_NAMES_CHARS)) break;
    list.push(n);
    chars += n.length + 2;
  }
  return `the ${kind} now has: ${list.join(', ')}${clean.length > list.length ? `, and ${clean.length - list.length} more` : ''}`;
}

/** Is this error line one that lists column names (kept whole by the scan log, the health table and the owner email)? */
export function isSchemaLine(text: string | null | undefined): boolean {
  return typeof text === 'string' && (text.includes(`${SCHEMA_MISMATCH}:`) || text.includes('shape may have changed'));
}

/** Is this stored error a schema mismatch? (the sources report flags it) */
export function isSchemaMismatch(error: string | null | undefined): boolean {
  return typeof error === 'string' && error.includes(`${SCHEMA_MISMATCH}:`);
}

/**
 * Review P2-C: a portal that answers 200 with an HTML page or an empty body is broken, not quiet. Reads the body as text once and says
 * which: 'empty response body' or 'response was not JSON'. Never throws (a body that cannot even be read is 'response was not JSON').
 */
export async function readJsonBody(res: Response): Promise<{ ok: true; body: unknown } | { ok: false; problem: 'empty response body' | 'response was not JSON' }> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return { ok: false, problem: 'response was not JSON' };
  }
  if (!text.trim()) return { ok: false, problem: 'empty response body' };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, problem: 'response was not JSON' };
  }
}

/** Per-request limit for a schema-unverified (probation) source: an unchecked portal must not hold the scan (review P2-E). */
export const UNVERIFIED_REQUEST_TIMEOUT_MS = 8000;
