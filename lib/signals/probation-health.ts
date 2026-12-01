/**
 * Round 41: why a feed can read "healthy, 38 new rows" in holler_source_health while holler_signals holds none of its rows.
 *
 * A probation source (Adapter.probation) is fetched and parsed like a live one, but its rows go to holler_source_samples only
 * (lib/signals/run.ts). Its scan_runs row and its holler_source_health row count those sample rows as `inserted` / `rows_new_last_run`
 * (lib/signals/types.ts Adapter.probation says so). So a probation feed that works looks exactly like a live feed that stores records:
 * healthy, rows seen, rows new. On 2026-12-01 arcgis-dc-311, arcgis-arlington-permits (Arlington, TEXAS) and, until PR #46 was
 * deployed, arcgis-dc-occupancy-permits and the Philadelphia Carto feeds read that way. Nothing was lost: their rows were samples by design.
 *
 * This module is the owner-facing fix: with HOLLER_PROBATION_HEALTH_SPLIT_ENABLED on, the daily health email names every probation source
 * that wrote samples in the last 24 hours and says the samples reach no member, and its 24 hour "new" total says how many of them were
 * samples. Pure: no database, no clock reads. Off, the email is exactly what it was.
 */
import type { HealthRun } from '@/lib/email/health';

export const PROBATION_HEALTH_FLAG = 'HOLLER_PROBATION_HEALTH_SPLIT_ENABLED';

/** Off unless "1", "true", "on" or "yes" (any case). Server only (the health email and its route), read at call time. */
export function probationHealthSplitEnabled(value: string | undefined = typeof process !== 'undefined' ? process.env.HOLLER_PROBATION_HEALTH_SPLIT_ENABLED : undefined): boolean {
  return typeof value === 'string' && /^(?:1|true|on|yes)$/i.test(value.trim());
}

export interface ProbationHealthBlock {
  /** Every registered probation source, sorted. */
  ids: string[];
  /** Probation sources with at least one sample written in the window, most samples first: [id, samples]. */
  wrote: Array<[string, number]>;
  /** Sample rows written by probation sources in the window (part of the report's totals24h.inserted). */
  samples24h: number;
}

const DAY_MS = 86_400_000;

/** The block for the health email from the report's runs (any order, any sources) and the probation ids. */
export function probationHealthBlock(input: { probationIds: readonly string[]; runs: readonly HealthRun[]; now: Date }): ProbationHealthBlock {
  const ids = [...new Set(input.probationIds)].sort();
  const set = new Set(ids);
  const since = input.now.getTime() - DAY_MS;
  const per = new Map<string, number>();
  for (const r of input.runs) {
    if (!r.source || !set.has(r.source)) continue;
    const t = r.started_at ? Date.parse(r.started_at) : NaN;
    if (!Number.isFinite(t) || t < since) continue;
    const n = typeof r.inserted === 'number' && r.inserted > 0 ? r.inserted : 0;
    if (n > 0) per.set(r.source, (per.get(r.source) ?? 0) + n);
  }
  const wrote = [...per.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { ids, wrote, samples24h: wrote.reduce((s, [, n]) => s + n, 0) };
}

/** The email lines (plain words, no em-dash). */
export function probationHealthLines(b: ProbationHealthBlock, maxNames = 25): string[] {
  const lines = [
    `${b.ids.length} sources are on probation: their rows go to holler_source_samples only and are never stored as records, matched or shown to a member, even when the source state says healthy with new rows.`,
  ];
  if (b.wrote.length === 0) lines.push('No probation source wrote samples in the last 24 hours.');
  else {
    const shown = b.wrote.slice(0, maxNames).map(([id, n]) => `${id} (${n})`);
    const more = b.wrote.length > maxNames ? `, and ${b.wrote.length - maxNames} more` : '';
    lines.push(`Samples written in the last 24 hours: ${b.samples24h}, by ${shown.join(', ')}${more}.`);
  }
  lines.push('To make one live, the owner reads its samples and removes probation: true from its config (GET /api/admin/sources lists the step).');
  return lines;
}
