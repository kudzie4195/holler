/**
 * Daily health report. Everything here is pure (no database, no clock reads, no email), so it is tested without mocks.
 * The route at app/api/cron/health reads holler_scan_runs and the counts, calls planHealth, then sends renderHealthEmail.
 */

import { EMAIL_STYLE, cardClose, wrapOpen, WRAP_CLOSE } from './theme';
import { isStageNote } from '../signals/stage';
import { isRunNote } from '../signals/probation-note';
import { agePhrase, STATE_LABEL, type SourceStateSummary } from '../signals/source-state';
import { firecrawlLines, type FirecrawlHealth } from '../firecrawl/health';
import { trialCheckLine, type TrialDbCheck } from '../auth/trial-check';
import { isSchemaLine, SCHEMA_ERROR_MAX } from '../signals/schema-check';
import type { BidInboxHealth } from '../signals/bid-inbox/health';
import { probationHealthLines, type ProbationHealthBlock } from '../signals/probation-health';

export interface HealthAdapter {
  id: string;
  label: string;
  kind: string;
  cadenceMinutes: number;
  /** Env keys the adapter needs that are not set. Such a source is "not configured", never "broken". */
  missingEnv?: string[];
  /**
   * Round 46 (lib/signals/retired-sources.ts, set by the route only while HOLLER_RETIRED_FEEDS_ENABLED is on): the upstream is gone. The
   * source is listed as retired with this reason, never judged by its runs.
   */
  retired?: string | null;
  /** Round 46 (same switch): the source is quiet for this recorded reason. Its "no new rows" line is a Watch line that says why. */
  knownQuiet?: string | null;
}

/** One holler_scan_runs row. */
export interface HealthRun {
  source: string | null;
  started_at: string | null;
  fetched: number | null;
  inserted: number | null;
  error: string | null;
}

export interface HealthCounts {
  newSignups24h: number | null;
  activeSubscribers: number | null;
  trialing: number | null;
  /** Users whose last_notified_at is inside 24 h. One digest per user per run, so this is "emails sent" within a rounding error. */
  usersEmailed24h: number | null;
}

export type ProblemCode = 'errored' | 'stale' | 'never_ran' | 'zero_rows_3d';

export interface SourceHealth {
  id: string;
  label: string;
  kind: string;
  cadenceMinutes: number;
  status: 'ok' | 'error' | 'never' | 'not_configured';
  lastRunAt: string | null;
  lastError: string | null;
  runs24h: number;
  fetched24h: number;
  inserted24h: number;
  problems: ProblemCode[];
}

export interface HealthReport {
  generatedAt: string;
  ok: boolean;
  /** Number of sources (plus the scanner itself) with at least one problem. */
  problemCount: number;
  subject: string;
  /** One line each, worst first. */
  problems: string[];
  /** Not broken yet, worth a look: an expected-to-produce source with nothing fetched in 24 h. */
  watch: string[];
  notConfigured: string[];
  scanner: { lastRunAt: string | null; minutesSinceLastRun: number | null };
  totals24h: { runs: number; fetched: number; inserted: number };
  counts: HealthCounts;
  sources: SourceHealth[];
  /**
   * Source states (lib/signals/source-state.ts): healthy, delayed, degraded, unavailable, not set up yet. Attached by the route after
   * planHealth; absent when the state read failed. Shown in the email as its own block, and it changes the subject only when the
   * run-level checks found nothing (so "all sources OK" is never printed over a degraded source).
   */
  sourceStates?: SourceStateSummary | null;
  /** Firecrawl credits and per-source state (lib/firecrawl/health.ts). Absent when nothing is configured or the read failed. */
  firecrawl?: FirecrawlHealth | null;
  /**
   * Advertised free trial (TRIAL_DAYS) against what the database enforces (lib/auth/trial-check.ts, migration 0028). Attached by the route;
   * absent when not checked. A mismatch, a missing migration or a read error replaces the all-clear subject and is appended to any other
   * subject (review r2 R6).
   */
  trialCheck?: TrialDbCheck | null;
  /**
   * The bid inbox (round 37, lib/signals/bid-inbox/health.ts): e-mails waiting, sources quiet for 21+ days, webhook failures in the last day.
   * Attached by the route only while HOLLER_BID_INBOX_ENABLED is on; absent (null) otherwise. When present its lines are ALWAYS printed
   * (a count of zero is a line too), and a read error, a webhook failure or a silent inbox is added to the subject.
   */
  bidInbox?: BidInboxHealth | null;
  /**
   * Round 41 (lib/signals/probation-health.ts): the probation sources and the sample rows they wrote in 24 h. Attached by the route only
   * while HOLLER_PROBATION_HEALTH_SPLIT_ENABLED is on; absent otherwise, and the email is then exactly what it was. Present, the email gets
   * an "On probation" block and the 24 hour "new" total says how many of its rows were samples, not records.
   */
  probation?: ProbationHealthBlock | null;
  /** Round 46: id to recorded quiet reason (HealthAdapter.knownQuiet), so the "never returned a row" line can say why. Empty when off. */
  knownQuiet?: Record<string, string>;
  /**
   * Round 49 (lib/site-feedback/service.ts loadFeedbackLine): "Feedback: N new (top missing trade: X)". Attached by the route only while
   * HOLLER_FEEDBACK_WIDGET is on; absent otherwise, and the email is then exactly what it was. Printed last in "Last 24 hours".
   */
  feedbackLine?: string | null;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A source is flagged when it has not run in this many cadences. */
export const STALE_CADENCES = 3;
/** Days of zero rows before a normally-productive source is flagged. */
export const ZERO_ROW_DAYS = 3;
/** The fastest adapters run every 15 minutes, so 3 missed ticks means the schedule itself is down. */
export const SCANNER_STALE_MINUTES = 45;
/** How far back the route must read runs: 3 days of zero rows needs 72 h of history, plus slack. */
export const HEALTH_LOOKBACK_HOURS = 96;

/** Kinds that produce rows nearly every day: weather alerts, storm reports, and city records (permits, 311, inspections, licenses). */
const PRODUCTIVE_KINDS = new Set(['alert', 'report', 'permit', 'civic']);

/** Kinds that can be empty for days in calm weather. They keep the errored, stale and watch rules but never raise zero_rows_3d. */
const MAY_BE_EMPTY_FOR_DAYS = new Set(['report']);

/**
 * Does this source normally return rows every day? Decided from the registry's kind and cadence:
 * productive kind, and checked at least daily (a source polled less often than that is too quiet to judge by days).
 * Storm reports (spc) can legitimately be empty for days in calm weather, so planHealth never raises zero_rows_3d for them.
 */
export function expectsRows(a: Pick<HealthAdapter, 'kind' | 'cadenceMinutes'>): boolean {
  return PRODUCTIVE_KINDS.has(a.kind) && a.cadenceMinutes <= 24 * 60;
}

export function formatAge(ms: number): string {
  const mins = Math.max(0, Math.round(ms / MIN));
  if (mins < 90) return `${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs} h`;
  return `${Math.round(hrs / 24)} days`;
}

function formatCadence(minutes: number): string {
  if (minutes < 90) return `${minutes} min`;
  const hrs = minutes / 60;
  return Number.isInteger(hrs) ? `${hrs} h` : `${hrs.toFixed(1)} h`;
}

function oneLine(s: string, max = 140): string {
  const t = s.replace(/\s+/g, ' ').replace(/\u2014/g, '-').trim();
  // Round 37: a schema mismatch line carries the real column names ("expected X; the layer now has: A, B, C"): the owner needs all of it
  // to make the next fix without opening anything, so it is cut only at the stored limit, never at 140.
  if (isSchemaLine(t)) return t.length > SCHEMA_ERROR_MAX ? `${t.slice(0, SCHEMA_ERROR_MAX - 3)}...` : t;
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

function ts(iso: string | null): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : NaN;
}

export function planHealth(input: {
  adapters: HealthAdapter[];
  runs: HealthRun[];
  counts: HealthCounts;
  now: Date;
}): HealthReport {
  const nowMs = input.now.getTime();
  const known = new Set(input.adapters.map((a) => a.id));

  const bySource = new Map<string, { t: number; r: HealthRun }[]>();
  for (const r of input.runs) {
    if (!r.source || !known.has(r.source)) continue; // ignores '_prune' and retired sources
    const t = ts(r.started_at);
    if (!Number.isFinite(t)) continue;
    const list = bySource.get(r.source);
    if (list) list.push({ t, r });
    else bySource.set(r.source, [{ t, r }]);
  }
  for (const list of bySource.values()) list.sort((a, b) => b.t - a.t);

  const sources: SourceHealth[] = [];
  const problemLines: { sev: number; line: string }[] = [];
  const watch: string[] = [];
  const notConfigured: string[] = [];
  const knownQuiet: Record<string, string> = {};
  const problemSources = new Set<string>();
  let newestRun = NaN;
  const totals = { runs: 0, fetched: 0, inserted: 0 };

  for (const a of input.adapters) {
    const base = { id: a.id, label: a.label, kind: a.kind, cadenceMinutes: a.cadenceMinutes };
    if (a.knownQuiet) knownQuiet[a.id] = a.knownQuiet;
    if (a.retired) {
      notConfigured.push(`${a.id}: retired upstream, not fetched (${oneLine(a.retired, 240)})`);
      sources.push({ ...base, status: 'not_configured', lastRunAt: null, lastError: null, runs24h: 0, fetched24h: 0, inserted24h: 0, problems: [] });
      continue;
    }
    if (a.missingEnv && a.missingEnv.length > 0) {
      notConfigured.push(`${a.id}: needs ${a.missingEnv.join(', ')}`);
      sources.push({ ...base, status: 'not_configured', lastRunAt: null, lastError: null, runs24h: 0, fetched24h: 0, inserted24h: 0, problems: [] });
      continue;
    }

    const rows = bySource.get(a.id) ?? [];
    const last = rows[0];
    const in24 = rows.filter((x) => x.t >= nowMs - DAY);
    const in72 = rows.filter((x) => x.t >= nowMs - ZERO_ROW_DAYS * DAY);
    const fetched24 = in24.reduce((n, x) => n + (x.r.fetched ?? 0), 0);
    const inserted24 = in24.reduce((n, x) => n + (x.r.inserted ?? 0), 0);
    totals.runs += in24.length;
    totals.fetched += fetched24;
    totals.inserted += inserted24;
    if (last && !(newestRun >= last.t)) newestRun = last.t;

    const problems: ProblemCode[] = [];
    // A stage-query note ("stage query: ...") is the optional second query failing or being refused. The source itself ran fine, so it is
    // one watch line for the source, never an error.
    // A probation note ("probation note: row cap reached ...", round 19 coverage) is a watch line the same way.
    const stageNote = last && (isStageNote(last.r.error) || isRunNote(last.r.error)) ? oneLine(last.r.error as string) : null;
    const lastError = last?.r.error && !stageNote ? oneLine(last.r.error) : null;
    if (stageNote) watch.push(`${a.id}: ${stageNote}`);

    if (!last) {
      problems.push('never_ran');
      problemLines.push({ sev: 2, line: `${a.id}: no run in the last ${HEALTH_LOOKBACK_HOURS} h (expected every ${formatCadence(a.cadenceMinutes)})` });
    } else {
      if (nowMs - last.t > STALE_CADENCES * a.cadenceMinutes * MIN) {
        problems.push('stale');
        problemLines.push({ sev: 2, line: `${a.id}: no run in ${formatAge(nowMs - last.t)} (expected every ${formatCadence(a.cadenceMinutes)})` });
      }
      if (lastError) {
        problems.push('errored');
        problemLines.push({ sev: 1, line: `${a.id}: errored on its latest run: ${lastError}` });
      }
    }

    if (last && !lastError && expectsRows(a)) {
      // 3 days of history means a run at (or just after) the 72 h mark; a source that only started yesterday is not judged yet.
      const earliest = rows[rows.length - 1].t;
      const coversWindow = earliest <= nowMs - ZERO_ROW_DAYS * DAY + 1.5 * a.cadenceMinutes * MIN;
      // `inserted` (new rows), not `fetched`: fetched counts every row inside the dataset's lookback window (7 to 30 days), so a portal that
      // stopped publishing still "fetches" the same old rows for that long and would be flagged only after the window drains plus 3 days.
      const inserted72 = in72.reduce((n, x) => n + (x.r.inserted ?? 0), 0);
      if (coversWindow && in72.length > 0 && inserted72 === 0 && !MAY_BE_EMPTY_FOR_DAYS.has(a.kind) && a.knownQuiet) {
        // Round 46: quiet for a recorded reason (retired-sources.ts KNOWN_QUIET_SOURCES): said once, as a Watch line, with the reason.
        watch.push(`${a.id}: no new rows for ${ZERO_ROW_DAYS} days, a recorded reason: ${oneLine(a.knownQuiet, 240)}`);
      } else if (coversWindow && in72.length > 0 && inserted72 === 0 && !MAY_BE_EMPTY_FOR_DAYS.has(a.kind)) {
        problems.push('zero_rows_3d');
        problemLines.push({ sev: 3, line: `${a.id}: no new rows for ${ZERO_ROW_DAYS} days running` });
      } else if (in24.length > 0 && fetched24 === 0) {
        watch.push(`${a.id}: nothing fetched in the last 24 h`);
      }
    }

    if (problems.length) problemSources.add(a.id);
    sources.push({
      ...base,
      status: !last ? 'never' : lastError ? 'error' : 'ok',
      lastRunAt: last ? new Date(last.t).toISOString() : null,
      lastError,
      runs24h: in24.length,
      fetched24h: fetched24,
      inserted24h: inserted24,
      problems,
    });
  }

  // Scanner-level: if nothing at all has run recently the schedule itself is down, which matters more than any one source.
  const configured = sources.filter((s) => s.status !== 'not_configured');
  const minutesSince = Number.isFinite(newestRun) ? Math.round((nowMs - newestRun) / MIN) : null;
  const scannerDown = configured.length > 0 && (minutesSince === null || minutesSince > SCANNER_STALE_MINUTES);
  const lines: string[] = [];
  if (scannerDown) {
    problemSources.add('scanner');
    lines.push(
      minutesSince === null
        ? `scanner: no scan has run in the last ${HEALTH_LOOKBACK_HOURS} h. Check the schedule (supabase/cron.sql) and CRON_SECRET.`
        : `scanner: last scan ran ${formatAge(minutesSince * MIN)} ago. Check the schedule (supabase/cron.sql) and CRON_SECRET.`,
    );
  }
  lines.push(...problemLines.sort((x, y) => x.sev - y.sev).map((p) => p.line));

  const problemCount = problemSources.size;
  const subject =
    problemCount === 0
      ? 'Holler health: all sources OK'
      : `Holler health: ${problemCount} ${problemCount === 1 ? 'source needs' : 'sources need'} attention`;

  return {
    generatedAt: input.now.toISOString(),
    ok: problemCount === 0,
    problemCount,
    subject,
    problems: lines,
    watch,
    notConfigured,
    scanner: { lastRunAt: Number.isFinite(newestRun) ? new Date(newestRun).toISOString() : null, minutesSinceLastRun: minutesSince },
    totals24h: totals,
    counts: input.counts,
    sources,
    ...(Object.keys(knownQuiet).length ? { knownQuiet } : {}),
  };
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const n = (v: number | null): string => (v === null ? 'unknown' : String(v));

/** The source name at the front of a report line ("id: ..."), or the whole line when there is no colon. */
function lineSource(line: string): string {
  const i = line.indexOf(':');
  return (i > 0 ? line.slice(0, i) : line).trim();
}

/** The closing line of any list that was cut. Names every source that is not shown, so nothing is dropped silently. */
function moreLine(names: string[]): string {
  return `...and ${names.length} more: ${names.join(', ')}`;
}

interface ProblemItem {
  line: string;
  names: string[];
  /** Outage-class lines (scanner down, no run, no new rows) are never cut. */
  keep: boolean;
}

export type ProblemKind = 'scanner' | 'never_ran' | 'stale' | 'zero_rows' | 'errored' | 'other';

const ERRORED_MARK = ': errored on its latest run: ';

/**
 * Which kind of line is this? planHealth writes the lines as text, so the renderer reads the wording. tests/ops/health-email-truncation.test.ts
 * feeds planHealth's real output for every kind through this function, so rewording a line there fails a test instead of silently
 * turning an outage line into a cuttable "other" line.
 */
export function classifyProblem(line: string): { kind: ProblemKind; id: string; detail: string } {
  const id = lineSource(line);
  const rest = line.slice(line.indexOf(':') + 1).trim();
  if (line.startsWith('scanner:')) return { kind: 'scanner', id, detail: rest };
  if (/^[^:]+: no run in the last /.test(line)) return { kind: 'never_ran', id, detail: rest.replace(/^no run in the last /, '') };
  if (/^[^:]+: no run in /.test(line)) return { kind: 'stale', id, detail: rest.replace(/^no run in /, '') };
  if (/^[^:]+: no new rows for /.test(line)) return { kind: 'zero_rows', id, detail: rest };
  if (line.includes(ERRORED_MARK)) return { kind: 'errored', id, detail: line.slice(line.indexOf(ERRORED_MARK) + ERRORED_MARK.length) };
  return { kind: 'other', id, detail: rest };
}

/** Error class names and URLs carry no cause by themselves ("TypeError: ...", "https://host/path: ..."). */
const GENERIC_PREFIX = /^(?:[A-Za-z]*Error|Exception|Failure|HTTPError)\s*:\s*/;

/** Numbers that differ per source in the same failure ("last 60 days", "newest is 2026-09-15"). Three-digit numbers (HTTP statuses) are causes, not data. */
const NUMBER = /\b\d{4}-\d{2}-\d{2}\b|\b(?:\d{1,2}|\d{4,})\b/g;

/**
 * The full cause of an error, with the source name, the "error:" prefix, generic error-class names and URLs taken out. A parenthesis is cut
 * only when it names the source itself ("(arcgis-x: from the layer's field list ...)"); any other parenthesis is part of the cause
 * ("extract_failed (timeout)"). Returns { key, label, nums }: key groups sources (numbers masked), label is what the email prints with
 * the numbers masked, nums are this source's own numbers in order.
 */
function causeOf(detail: string, id: string): { key: string; label: string; nums: string[] } {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const idRe = new RegExp(`(^|[\\s:(])${esc}(?=[:\\s)]|$)`, 'g');
  let t = detail.replace(/^error:\s*/i, '').replace(/^[\s:]+/, '');
  for (let i = 0; i < 3 && GENERIC_PREFIX.test(t); i++) t = t.replace(GENERIC_PREFIX, '');
  const host = /https?:\/\/([^\s/:?#]+)/i.exec(t)?.[1] ?? '';
  const open = t.search(new RegExp(`\\s\\([^)]*${esc}`));
  if (open > 0) t = t.slice(0, open);
  t = t.replace(idRe, '$1').replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').replace(/^[\s:,]+/, '').trim();
  // oneLine() cut the message at a fixed length: drop a trailing partial word and the dots so the label never ends mid-phrase.
  if (/\.\.\.$/.test(t)) {
    t = t.replace(/\.\.\.$/, '').replace(/\s+\S*$/, '');
    while (/\s(?:due|to|of|the|a|an|in|on|for|with|by|and|or|at|from|not|is|was)$/i.test(t)) t = t.replace(/\s+\S+$/, '');
  }
  t = t.replace(/[\s,:;]+$/, '');
  if (!t) t = host || 'no message';
  const nums = t.match(NUMBER) ?? [];
  const label = t.replace(NUMBER, '\uE000');
  return { key: label.toLowerCase(), label, nums };
}

/**
 * Turns the report's problem lines into the lines the owner reads, without changing which sources count as problems.
 * Order: scanner, never-ran sources, stale sources, sources with no new rows, then errors, then anything else.
 *  - Scanner, never-ran, stale and "no new rows" lines are always shown (the outage class). Two or more of the same kind share one line
 *    that names every source.
 *  - Errors with the same full cause (the message less the source name, generic error class and URLs, and the detail in parentheses)
 *    collapse into one line with a count and the names. Different causes stay on different lines.
 *  - Errors and other lines past `maxLines` are replaced by one closing "...and N more: <source names>" line.
 * Identical input lines are shown once.
 */
export function condenseProblems(problems: string[], maxLines: number): string[] {
  const scanner: ProblemItem[] = [];
  const never: { id: string; detail: string }[] = [];
  const stale: { id: string; detail: string }[] = [];
  const zero: { id: string; line: string }[] = [];
  const errors = new Map<string, { label: string; list: { id: string; detail: string; nums: string[] }[] }>();
  const other: ProblemItem[] = [];
  for (const line of new Set(problems)) {
    const c = classifyProblem(line);
    if (c.kind === 'scanner') scanner.push({ line, names: [c.id], keep: true });
    else if (c.kind === 'never_ran') never.push(c);
    else if (c.kind === 'stale') stale.push(c);
    else if (c.kind === 'zero_rows') zero.push({ id: c.id, line });
    else if (c.kind === 'errored') {
      const cause = causeOf(c.detail, c.id);
      const g = errors.get(cause.key);
      const member = { id: c.id, detail: c.detail, nums: cause.nums };
      if (g) g.list.push(member);
      else errors.set(cause.key, { label: cause.label, list: [member] });
    } else other.push({ line, names: [c.id], keep: false });
  }

  const items: ProblemItem[] = [...scanner];
  if (never.length === 1) items.push({ line: `${never[0].id}: no run in the last ${never[0].detail}`, names: [never[0].id], keep: true });
  else if (never.length > 1) {
    const names = never.map((x) => x.id);
    const d = never.map((x) => x.detail.replace(/^\d+ h \(/, '').replace(/\)$/, ''));
    const same = d.every((x) => x === d[0]);
    items.push({ line: `${names.length} sources: no run in the last ${HEALTH_LOOKBACK_HOURS} h${same ? ` (${d[0]})` : ''}: ${never.map((x, i) => (same ? x.id : `${x.id} (${d[i]})`)).join(', ')}`, names, keep: true });
  }
  if (stale.length === 1) items.push({ line: `${stale[0].id}: no run in ${stale[0].detail}`, names: [stale[0].id], keep: true });
  else if (stale.length > 1) {
    const names = stale.map((x) => x.id);
    const d = stale.map((x) => x.detail.replace(' (expected ', ', ').replace(/\)$/, ''));
    const same = d.every((x) => x === d[0]);
    items.push({ line: `${names.length} sources: no recent run${same ? ` (${d[0]})` : ''}: ${stale.map((x, i) => (same ? x.id : `${x.id} (${d[i]})`)).join(', ')}`, names, keep: true });
  }
  if (zero.length === 1) items.push({ line: zero[0].line, names: [zero[0].id], keep: true });
  else if (zero.length > 1) {
    const names = zero.map((x) => x.id);
    items.push({ line: `${names.length} sources: no new rows for ${ZERO_ROW_DAYS} days running: ${names.join(', ')}`, names, keep: true });
  }
  for (const { label, list } of errors.values()) {
    if (list.length === 1) {
      items.push({ line: `${list[0].id}${ERRORED_MARK}${list[0].detail}`, names: [list[0].id], keep: false });
    } else {
      const names = list.map((e) => e.id);
      // Numbers that differ between sources are printed per source, never one source's numbers for the group.
      const same = list.every((e) => e.nums.join('|') === list[0].nums.join('|'));
      const own = [...list[0].nums];
      const cause = same ? label.replace(/\uE000/g, () => own.shift() ?? 'N') : label.replace(/\uE000/g, 'N');
      const who = same ? names.join(', ') : list.map((e) => (e.nums.length ? `${e.id} (${e.nums.join(', ')})` : e.id)).join(', ');
      items.push({ line: `${names.length} sources errored on their latest run (${cause}): ${who}`, names, keep: false });
    }
  }
  items.push(...other);

  const out: ProblemItem[] = [];
  const cut: string[] = [];
  let room = Math.max(0, maxLines - items.filter((i) => i.keep).length);
  for (const it of items) {
    if (it.keep) out.push(it);
    else if (room > 0) {
      out.push(it);
      room--;
    } else cut.push(...it.names);
  }
  const lines = out.map((i) => i.line);
  if (cut.length) lines.push(moreLine(cut));
  return lines;
}

/** Plain text first: problems at the top, then the 24 h numbers. Cut lists end with "...and N more: <names>", never silently. */
export function renderHealthEmail(report: HealthReport, maxLines = 25): { subject: string; text: string; html: string } {
  const blocks: { title: string; lines: string[] }[] = [];
  if (report.problems.length) blocks.push({ title: 'Needs attention', lines: condenseProblems(report.problems, maxLines) });
  if (report.watch.length) {
    const shownWatch = report.watch.slice(0, 10);
    if (report.watch.length > shownWatch.length) shownWatch.push(moreLine(report.watch.slice(10).map(lineSource)));
    blocks.push({ title: 'Watch', lines: shownWatch });
  }
  if (report.notConfigured.length) blocks.push({ title: 'Not configured (skipped on purpose)', lines: report.notConfigured });
  const states = report.sourceStates;
  let subject = report.subject;
  if (states) {
    const c = states.counts;
    const lines = [
      `${c.healthy} healthy, ${c.delayed} delayed, ${c.degraded} degraded, ${c.unavailable} unavailable, ${c.not_set_up} ${STATE_LABEL.not_set_up.toLowerCase()} (of ${states.total})`,
    ];
    const attention = states.attention.filter((x) => x.state !== 'not_set_up');
    for (const r of attention.slice(0, maxLines)) {
      const run = r.sinceSuccessMs === null ? 'no successful run yet' : `last successful run ${agePhrase(r.sinceSuccessMs)} ago`;
      const rec = r.lastRecordAt === null ? 'no record received yet' : `newest record ${agePhrase(Math.max(0, Date.parse(report.generatedAt) - Date.parse(r.lastRecordAt)))} ago`;
      lines.push(`${r.id}: ${STATE_LABEL[r.state].toLowerCase()}, ${run}, ${rec} (${r.detail})`);
    }
    if (attention.length > maxLines) lines.push(moreLine(attention.slice(maxLines).map((x) => x.id)));
    // Healthy by the rules (it runs and does not fail) but has never returned a row in its history: worth a look, not an alarm.
    // Round 46: a source whose quiet has a recorded reason (HOLLER_RETIRED_FEEDS_ENABLED) is named apart, with the reason.
    const why = report.knownQuiet ?? {};
    const unknown = states.quiet.filter((q) => !why[q.id]);
    const known = states.quiet.filter((q) => why[q.id]);
    if (unknown.length > 0) {
      lines.push(`Running but never returned a row in the history we hold (check the source is still right): ${unknown.map((q) => q.id).join(', ')}`);
    }
    if (known.length > 0) {
      lines.push(`Running but never returned a row, for a recorded reason: ${known.map((q) => `${q.id} (${oneLine(why[q.id], 200)})`).join('; ')}`);
    }
    blocks.push({ title: 'Source states', lines });
    if (states.behind > 0 && report.problemCount === 0) {
      subject = `Holler health: ${states.behind} ${states.behind === 1 ? 'source is' : 'sources are'} behind on data`;
    }
  }
  if (report.probation) blocks.push({ title: 'On probation (samples only, reach no member)', lines: probationHealthLines(report.probation) });
  if (report.firecrawl) blocks.push({ title: 'Firecrawl (agency bid pages)', lines: firecrawlLines(report.firecrawl) });
  if (report.trialCheck) {
    blocks.push({ title: 'Free trial length', lines: [trialCheckLine(report.trialCheck)] });
    // A mismatch or a read failure (which must not hide a mismatch behind an all-clear, review F10) is ADDED to the subject: it replaces
    // only the all-clear, never "N sources need attention" or "N sources are behind on data" (review r2 R6).
    const trialPart =
      report.trialCheck.status === 'mismatch' || report.trialCheck.status === 'not_applied'
        ? 'free trial length does not match the database'
        : report.trialCheck.status === 'error'
          ? 'could not check the free trial length'
          : null;
    if (trialPart) subject = report.problemCount === 0 && subject === report.subject ? `Holler health: ${trialPart}` : `${subject}; ${trialPart}`;
  }
  if (report.bidInbox) {
    blocks.push({ title: 'Bid inbox', lines: report.bidInbox.lines });
    if (report.bidInbox.attention) subject = report.problemCount === 0 && subject === report.subject ? 'Holler health: bid inbox needs attention' : `${subject}; bid inbox needs attention`;
  }
  const c = report.counts;
  blocks.push({
    title: 'Last 24 hours',
    lines: [
      `Scans: ${report.totals24h.runs} runs, ${report.totals24h.fetched} rows fetched, ${report.totals24h.inserted} new${report.probation ? ` (${report.probation.samples24h} of them probation samples, not records)` : ''}`,
      `New signups: ${n(c.newSignups24h)}`,
      `Active subscribers: ${n(c.activeSubscribers)} (in free trial: ${n(c.trialing)})`,
      `Users emailed: ${n(c.usersEmailed24h)}`,
      ...(report.feedbackLine ? [report.feedbackLine] : []),
    ],
  });

  const text = [subject, ...blocks.map((b) => `\n${b.title}\n${b.lines.map((l) => `- ${l}`).join('\n')}`)].join('\n') + '\n';
  const html =
    wrapOpen(600) +
    `<h1 style="${EMAIL_STYLE.h1};font-size:22px;margin:0 0 12px 0">${esc(subject)}</h1>` +
    blocks
      .map((b) => `<h2 style="${EMAIL_STYLE.h2};font-size:15px;margin:16px 0 4px 0">${esc(b.title)}</h2><ul style="margin:0;padding-left:20px">${b.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`)
      .join('') +
    cardClose() +
    WRAP_CLOSE;
  return { subject, text, html };
}
