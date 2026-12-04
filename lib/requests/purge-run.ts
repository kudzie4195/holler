import type { SupabaseClient } from '@supabase/supabase-js';
import { expireRequestPages } from './cache';
import type { PurgeResult } from './service';
import type { RoutedDeps, RoutedResult } from './routed-expiry';
import { requestRoutingEnabled, requestsV2Enabled } from './v2-switch';

/** The real send and site URL, only while a request switch is on. */
async function defaultRoutedDeps(db: SupabaseClient): Promise<RoutedDeps | null> {
  if (!requestsV2Enabled() && !requestRoutingEnabled()) return null;
  const [{ sendRequestEmail }, { siteUrl }] = await Promise.all([import('./mailer'), import('@/lib/env')]);
  return { db, send: sendRequestEmail, siteUrl };
}

/** Most time the scan cron gives the request purge before it starts the scan (the function has 60 s in all). */
export const PURGE_BUDGET_MS = 8_000;

/**
 * Resident-request housekeeping for the scan cron, run BEFORE the scan so a slow scan can never starve the deletions the legal pages
 * promise (review P1-5). Bounded by `budgetMs`: past it the scan goes ahead and the purge reports a timeout (its next run, 15 minutes
 * later, picks up where this one stopped; every step is idempotent). Never throws. When it deleted public rows it also expires the
 * cached pages that listed them.
 */
export async function runRequestPurge(
  db: SupabaseClient,
  budgetMs: number = PURGE_BUDGET_MS,
  /**
   * Round 47 (review P1-1): the routed-request step (lib/requests/routed-expiry.ts). Undefined: built here only while HOLLER_REQUESTS_V2
   * or HOLLER_REQUEST_ROUTING is on (off, the purge is exactly what it was and its result has no `routed` key). Null: skip it.
   */
  routed?: RoutedDeps | null,
): Promise<PurgeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { purgeEndedRequests } = await import('./service');
    const step = routed === undefined ? await defaultRoutedDeps(db) : routed;
    let routedResult: RoutedResult | undefined;
    if (step) {
      // Before the 30-day wipe: the email goes out while the address is still there.
      const { runRoutedExpiry } = await import('./routed-expiry');
      routedResult = await runRoutedExpiry(step);
    }
    const timeout = new Promise<PurgeResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ purged: 0, deletedPending: 0, signalsDeleted: 0, error: `purge passed ${Math.round(budgetMs / 1000)} s, scan started` }),
        budgetMs,
      );
    });
    const result = await Promise.race([purgeEndedRequests(db), timeout]);
    if (result.signalsDeleted > 0 || (routedResult?.notified ?? 0) > 0) expireRequestPages();
    return routedResult ? { ...result, routed: routedResult } : result;
  } catch (e) {
    return { purged: 0, deletedPending: 0, signalsDeleted: 0, error: e instanceof Error ? e.message.slice(0, 200) : 'purge failed' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
