import type { SupabaseClient } from '@supabase/supabase-js';
import { CHECK_VERDICTS, NOT_LIVE_VERDICTS, checkLogStats, type CheckVerdict } from './log';
import { readAllPages } from '@/lib/signals/store';

/**
 * Round 38: the owner's view of the /check log (HOLLER_CHECK_LOG_ENABLED): answers in the last 7 and 30 days by verdict, and the 20 trade and
 * ZIP pairs asked most often whose answer was not live (limited, storm, waitlist, outside or no_data). Counts only: a ZIP, a trade and a
 * number. Nothing that names a visitor is stored, so nothing can be shown. A failed or missing read is `readable: false`, never a zero.
 *
 * Read in pages of 1000, at most MAX_PAGES (50,000 rows of the last 30 days); past that `capped` is true and every count is a floor.
 * "Went on to sign-up" is the number of answers whose sign-up button was followed to the sign-up page (lib/check/log.ts), a floor too: a
 * visitor who types the address or has no script-free path is not counted.
 */
export const MAX_PAGES = 50;
export const TOP_PAIRS = 20;

type VerdictCounts = Record<CheckVerdict, number>;

export interface CheckLogWindow {
  days: number;
  total: number;
  byVerdict: VerdictCounts;
  /** Answers whose sign-up page was opened from their button. */
  signupStarted: number;
}

export interface CheckLogPair {
  trade: string;
  zip: string;
  asked: number;
  /** The verdict this pair got most often in the last 30 days. */
  verdict: CheckVerdict;
  /** The measured centre of the newest row, or null. */
  cell: string | null;
  signupStarted: number;
}

export interface CheckLogReport {
  generatedAt: string;
  readable: boolean;
  /** True when the read stopped at MAX_PAGES: every count is a floor. */
  capped: boolean;
  last7: CheckLogWindow;
  last30: CheckLogWindow;
  /** Not-live pairs, most asked first (then trade, then ZIP). */
  topNotLive: CheckLogPair[];
  /** This server instance's own write counters (lib/check/log.ts): a sample, since an instance is short-lived. */
  writer: { written: number; failed: number; dropped: number; deduped: number; lastErrorCode: string | null };
}

interface Row {
  zip: string;
  trade: string;
  verdict: string;
  cell: string | null;
  created_at: string;
  signup_started_at: string | null;
}

const zero = (): VerdictCounts => ({ live: 0, limited: 0, storm: 0, waitlist: 0, outside: 0, no_data: 0 });
const windowOf = (days: number): CheckLogWindow => ({ days, total: 0, byVerdict: zero(), signupStarted: 0 });

export function summarizeCheckLog(rows: readonly Row[], now: Date, capped = false): CheckLogReport {
  const cut7 = now.getTime() - 7 * 86_400_000;
  const last7 = windowOf(7);
  const last30 = windowOf(30);
  const pairs = new Map<string, { trade: string; zip: string; asked: number; byVerdict: VerdictCounts; cell: string | null; cellAt: number; signupStarted: number }>();
  for (const r of rows) {
    if (!(CHECK_VERDICTS as readonly string[]).includes(r.verdict)) continue;
    const v = r.verdict as CheckVerdict;
    const at = Date.parse(r.created_at);
    if (!Number.isFinite(at)) continue;
    const started = r.signup_started_at ? 1 : 0;
    for (const w of at >= cut7 ? [last7, last30] : [last30]) {
      w.total++;
      w.byVerdict[v]++;
      w.signupStarted += started;
    }
    if ((NOT_LIVE_VERDICTS as readonly string[]).includes(v)) {
      const key = `${r.trade}|${r.zip}`;
      const p = pairs.get(key) ?? { trade: r.trade, zip: r.zip, asked: 0, byVerdict: zero(), cell: null, cellAt: -1, signupStarted: 0 };
      p.asked++;
      p.byVerdict[v]++;
      p.signupStarted += started;
      if (at > p.cellAt) {
        p.cellAt = at;
        p.cell = r.cell;
      }
      pairs.set(key, p);
    }
  }
  const topNotLive = [...pairs.values()]
    .map((p): CheckLogPair => {
      const verdict = NOT_LIVE_VERDICTS.reduce((best, v) => (p.byVerdict[v] > p.byVerdict[best] ? v : best), NOT_LIVE_VERDICTS[0]);
      return { trade: p.trade, zip: p.zip, asked: p.asked, verdict, cell: p.cell, signupStarted: p.signupStarted };
    })
    .sort((a, b) => b.asked - a.asked || a.trade.localeCompare(b.trade) || a.zip.localeCompare(b.zip))
    .slice(0, TOP_PAIRS);
  return {
    generatedAt: now.toISOString(),
    readable: true,
    capped,
    last7,
    last30,
    topNotLive,
    writer: { written: checkLogStats.written, failed: checkLogStats.failed, dropped: checkLogStats.dropped, deduped: checkLogStats.deduped, lastErrorCode: checkLogStats.lastErrorCode },
  };
}

/** The report from the database. A read failure (including the table missing before migration 0043) is `readable: false`. Never throws. */
export async function loadCheckLogReport(db: Pick<SupabaseClient, 'from'>, now: Date): Promise<CheckLogReport> {
  try {
    const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    const rows = await readAllPages<Row>(
      (from, to) =>
        db
          .from('holler_check_log')
          .select('zip, trade, verdict, cell, created_at, signup_started_at')
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      MAX_PAGES,
    );
    return summarizeCheckLog(rows, now, rows.length >= MAX_PAGES * 1000);
  } catch {
    const empty = summarizeCheckLog([], now);
    return { ...empty, readable: false };
  }
}
