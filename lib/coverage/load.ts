import { cacheLife } from 'next/cache';
import type { Lang } from '@/lib/i18n';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadSourceStates } from '@/lib/signals/source-state-load';
import { buildCoverage, type CoverageInputs } from './model';
import { coverageInputs, coverageView, type CoverageView } from './view';

/**
 * Round 43: the /coverage page's data for one language. Cached ('use cache') about an hour; a failed state read is remembered for a minute
 * only, and the page still renders the list from the switched-on feeds (lib/coverage/model.ts statusKnown false). Never throws.
 *
 * The source states are the ones /check's coverage notice uses (lib/signals/source-state-load.ts loadSourceStates: holler_source_health
 * and recent holler_scan_runs, selects only, with the service-role client because holler_source_health is not public). Only each
 * source's state and newest record date are kept. They are read here, not through lib/signals/source-state-snapshot.ts, because that
 * one is a remote cache and a remote cache inside this page cache would only be filled at request time, leaving the list out of the
 * prerendered page.
 */
export async function loadCoverageStates(now: Date): Promise<CoverageInputs['states']> {
  try {
    const results = await loadSourceStates(createAdminClient(), now);
    return Object.fromEntries(results.map((r) => [r.id, { state: r.state, lastRecordAt: r.lastRecordAt }]));
  } catch {
    return null;
  }
}

export async function loadCoverageView(lang: Lang): Promise<CoverageView> {
  'use cache';
  const now = new Date();
  const states = await loadCoverageStates(now);
  cacheLife(states ? { stale: 300, revalidate: 3600, expire: 7200 } : { stale: 60, revalidate: 60, expire: 300 });
  return coverageView(buildCoverage(coverageInputs(states, now.getTime())), lang, now.toISOString());
}
