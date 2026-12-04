import { cacheLife } from 'next/cache';
import { sourcePlaces } from '@/lib/admin/metros';
import { enabledDatasets, localDatasetIds } from '@/lib/signals/capabilities';
import { readSourceHealth } from '@/lib/signals/health';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { RETIRED_SOURCES, retiredFeedsEnabled } from '@/lib/signals/retired-sources';
import { missingEnvFor } from '@/lib/signals/run';
import { computeSourceStates, type ScanRunRow } from '@/lib/signals/source-state';
import { withProbationSetup } from '@/lib/signals/source-state-load';
import { readAllPages, type Db } from '@/lib/signals/store';
import { createAdminClient } from '@/lib/supabase/admin';
import { buildShowcase, isLaunchMarket, type MarketId, type ShowcaseAdapter, type ShowcaseSource } from './model';

/**
 * Round 49: the data behind "What Holler reads here" (lib/showcase/model.ts). Server only. Selects only, with the service-role client
 * (holler_source_health is not public): the health rows and 14 days of holler_scan_runs for the launch-market sources, the same reads and
 * the same state rules (computeSourceStates, withProbationSetup, missingEnvFor) the daily health email uses. Cached ('use cache') about an
 * hour; a failed read is remembered for a minute and lists nothing (no state, no claim). Never throws.
 */
export const RECORD_WINDOW_DAYS = 14;
const DAY_MS = 86_400_000;

/**
 * Every registered adapter, as the showcase needs it. "Claimed" is the site's own rule (review P2-2): a city or county record feed counts
 * only while it is in enabledDatasets() (verified, not coverageClaim false, Carto only with HOLLER_CARTO_COVERAGE_ENABLED), exactly what
 * /check, the city pages and /coverage claim; any other adapter (property sales, bids) by its probation flag alone.
 */
export function showcaseAdapters(): ShowcaseAdapter[] {
  const local = localDatasetIds();
  const enabled = new Set(enabledDatasets().map((d) => d.id));
  return ALL_ADAPTERS.map((a) => ({
    id: a.id,
    label: a.label,
    kind: a.kind,
    probation: !!a.probation,
    sourceUrl: a.sourceUrl,
    claimed: !local.has(a.id) || enabled.has(a.id),
  }));
}

/** Probation sources retired upstream right now (HOLLER_RETIRED_FEEDS_ENABLED). Code only, no read. */
export function retiredNow(): string[] {
  return retiredFeedsEnabled() ? ALL_ADAPTERS.filter((a) => a.probation && RETIRED_SOURCES[a.id]).map((a) => a.id) : [];
}

/** Source id to market for the launch-market sources only. */
export function marketSourceIds(): string[] {
  const places = sourcePlaces();
  return ALL_ADAPTERS.filter((a) => isLaunchMarket(places.get(a.id))).map((a) => a.id);
}

export interface ShowcaseData {
  /** Source states by id, or null when they could not be read. */
  states: Record<string, { state: string }> | null;
  records14d: Record<string, number> | null;
  /** Retired sources (HOLLER_RETIRED_FEEDS_ENABLED on), read with the states. */
  retired: string[];
  asOf: string;
}

/** The reads, against any client (tests pass a fake). */
export async function readShowcaseData(db: Db, now: Date): Promise<Omit<ShowcaseData, 'asOf'>> {
  const ids = new Set(marketSourceIds());
  const listed = ALL_ADAPTERS.filter((a) => ids.has(a.id));
  const adapters = (
    await withProbationSetup(db, listed.map((a) => ({ id: a.id, kind: a.kind, cadenceMinutes: a.cadenceMinutes, missingEnv: missingEnvFor(a), probation: !!a.probation })))
  ).map(({ id, kind, cadenceMinutes, missingEnv }) => ({ id, kind, cadenceMinutes, missingEnv }));
  const since = new Date(now.getTime() - RECORD_WINDOW_DAYS * DAY_MS).toISOString();
  const [health, runs] = await Promise.all([
    readSourceHealth(db),
    ids.size === 0
      ? Promise.resolve([] as (ScanRunRow & { inserted: number | null })[])
      : readAllPages<ScanRunRow & { inserted: number | null }>(
          (from, to) =>
            db
              .from('holler_scan_runs')
              .select('source, started_at, fetched, inserted, error')
              .in('source', [...ids])
              .gte('started_at', since)
              .order('started_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          15,
        ),
  ]);
  const results = computeSourceStates({ adapters, health, runs, now });
  const records14d: Record<string, number> = {};
  for (const r of runs) {
    if (!r.source || !ids.has(r.source)) continue;
    records14d[r.source] = (records14d[r.source] ?? 0) + (typeof r.inserted === 'number' && r.inserted > 0 ? r.inserted : 0);
  }
  return {
    states: Object.fromEntries(results.map((r) => [r.id, { state: r.state }])),
    records14d,
    retired: retiredNow().filter((id) => ids.has(id)),
  };
}

/**
 * For the prerendered pages only (the city pages and /coverage: ISR, about one read per page per hour). /check never calls this: it uses
 * showcaseFromSnapshot (review P1-2), because a plain 'use cache' is per instance and /check renders per request.
 */
export async function loadShowcaseData(): Promise<ShowcaseData> {
  'use cache';
  const now = new Date();
  try {
    const data = await readShowcaseData(createAdminClient(), now);
    cacheLife({ stale: 300, revalidate: 3600, expire: 7200 });
    return { ...data, asOf: now.toISOString() };
  } catch {
    cacheLife({ stale: 60, revalidate: 60, expire: 300 });
    return { states: null, records14d: null, retired: [], asOf: now.toISOString() };
  }
}

/**
 * /check (review P1-2): the showcase from the source-state snapshot /check already loads (lib/signals/source-state-snapshot.ts, shared
 * remote cache, the same state rules), so the block adds no database query to a /check render. No 14 day counts there (the snapshot
 * carries none); the city pages and /coverage, which are prerendered, show them. Null when the snapshot could not be read.
 */
export function showcaseFromSnapshot(snapshot: { generatedAt: string; states: Record<string, { state: string }> } | null | undefined): ShowcaseData | null {
  if (!snapshot) return null;
  return { states: snapshot.states, records14d: null, retired: retiredNow(), asOf: snapshot.generatedAt };
}

/** The listed sources of every launch market from loaded data. */
export function showcaseFrom(data: Pick<ShowcaseData, 'states' | 'records14d' | 'retired'>): Record<MarketId, ShowcaseSource[]> {
  return buildShowcase({
    adapters: showcaseAdapters(),
    places: sourcePlaces(),
    states: data.states,
    retired: new Set(data.retired),
    records14d: data.records14d,
  });
}
