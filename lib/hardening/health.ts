import type { SupabaseClient } from '@supabase/supabase-js';
import { refreshCrawlerRanges, type RefreshResult } from './crawlers';
import { logDay, type LogSurface } from './log-mode';
import type { HardeningMode } from './switch';

/**
 * Round 50: the health email's hardening lines (only while HOLLER_HARDENING_ENABLED is "log" or on; off, the email is unchanged).
 * 1. The crawler lists: the cron fetches every vendor list itself and says, per list, whether the vendor file was read now, how old the
 *    vendor says it is, and when it falls back to the bundled copy (and whether that copy is still the round 50 seed).
 * 2. Log mode and on: how many page and check requests went over the limit yesterday and today, from how many addresses. In log mode
 *    nobody was limited; the line says so.
 */
const STALE_DAYS = 14;

export function crawlerListLine(results: RefreshResult[], now: number): string {
  const bad: string[] = [];
  let fresh = 0;
  for (const r of results) {
    const ageDays = r.creationTime ? Math.floor((now - Date.parse(r.creationTime)) / 86_400_000) : null;
    if (!r.ok) {
      bad.push(`${r.id} not read (${r.error ?? 'error'}), using the bundled copy${r.seed ? ' (still the seed: run npm run crawler-ranges:refresh and commit)' : ''}`);
    } else if (ageDays !== null && ageDays > STALE_DAYS) {
      bad.push(`${r.id} read but the vendor file is ${ageDays} days old`);
    } else {
      fresh += 1;
    }
  }
  const head = `Crawler IP lists: ${fresh} of ${results.length} read fresh from the vendors today`;
  return bad.length ? `${head}; ${bad.join('; ')}.` : `${head}.`;
}

interface Row {
  key: string;
  count: number;
}

export function overLimitLines(rows: Row[], mode: HardeningMode, now: number): string[] {
  const days = [logDay(now - 86_400_000), logDay(now)];
  const lines: string[] = [];
  const label: Record<LogSurface, string> = { page: 'record page (/local, /for, /storms)', check: 'free check' };
  for (const surface of ['page', 'check'] as LogSurface[]) {
    const parts = days.map((day, i) => {
      const total = rows.find((r) => r.key === `hardening-log:${surface}:${day}`)?.count ?? 0;
      const buckets = rows.filter((r) => r.key.startsWith(`hardening-log:${surface}-bucket:${day}:`)).length;
      return `${i === 0 ? 'yesterday' : 'today so far'} ${total.toLocaleString('en-US')} from ${buckets.toLocaleString('en-US')} address${buckets === 1 ? '' : 'es'}`;
    });
    lines.push(`Hardening ${mode === 'log' ? 'log mode (nobody was limited)' : 'on'}: ${label[surface]} requests over the limit: ${parts.join(', ')}.`);
  }
  return lines;
}

/** Never throws: a failed read becomes its own line. */
export async function hardeningHealthLines(db: SupabaseClient, mode: HardeningMode, now: number = Date.now()): Promise<string[]> {
  if (mode === 'off') return [];
  const lines = [crawlerListLine(await refreshCrawlerRanges(), now)];
  try {
    const { data, error } = await db
      .from('holler_rate_limits')
      .select('key,count')
      .like('key', 'hardening-log:%')
      .gte('window_start', new Date(now - 3 * 86_400_000).toISOString())
      .limit(50_000);
    if (error) throw new Error(error.message);
    lines.push(...overLimitLines((data ?? []) as Row[], mode, now));
  } catch {
    lines.push('Hardening: the over-limit counters could not be read.');
  }
  return lines;
}
