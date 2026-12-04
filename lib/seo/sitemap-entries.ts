import { cacheLife } from 'next/cache';
import { CITIES, STATES, cityPath, citiesInState } from '@/lib/geo';
import { CATEGORIES } from '@/lib/signals/categories';
import { absoluteUrl } from './canonical';
import { ES_PAIRS, ES_SITEMAP_PAIRS, type EsPair } from '@/lib/i18n/seo';
import { loadPlaceCounts, type PlaceCounts } from './data';
import { selectIndexableCities } from './select';
import { GUIDES, guidePath } from './guides';
import { isTradeIndexable, loadTradeSignals } from './trade-data';
import { tradePath } from './trade-view';
import { newestPast } from '../time';
import { COVERAGE_PATH, COVERAGE_PATH_ES, coverageMapEnabled } from '../coverage/switch';
import { requestsV2Enabled } from '../requests/v2-switch';
import { WEEK_INDEX_MIN, mondayOf, isoDay, weekPath } from './week';

export interface SitemapEntry {
  url: string;
  /** Omitted when the real last-change time is unknown. Never the build time. */
  lastModified?: Date;
  changeFrequency: 'daily' | 'weekly' | 'monthly';
  priority: number;
  /** hreflang links: the Spanish pair of a page (lib/i18n/seo.ts). Only the pages that have a Spanish version carry it. */
  alternates?: { languages: Record<string, string> };
}

export interface TradeLive {
  id: string;
  count: number;
  latestAt: string | null;
}

function toDate(iso: string | null | undefined): Date | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t) : undefined;
}

function maxDate(isos: (string | undefined)[]): Date | undefined {
  let best: number | undefined;
  for (const i of isos) {
    const t = i ? Date.parse(i) : NaN;
    if (Number.isFinite(t) && (best === undefined || t > best)) best = t;
  }
  return best === undefined ? undefined : new Date(best);
}

function entry(path: string, changeFrequency: SitemapEntry['changeFrequency'], priority: number, lastModified?: Date): SitemapEntry {
  const e: SitemapEntry = { url: absoluteUrl(path), changeFrequency, priority };
  if (lastModified) e.lastModified = lastModified;
  return e;
}

/**
 * Pure builder. City `lastModified` is the place's `latest_at` from holler_place_counts; with no
 * latest_at (column not migrated yet, or DB down) the field is left out. With the DB down no city pages
 * are listed at all, only state pages. Trade pages are listed only when their live list is long enough to be indexable.
 *
 * Weekly pages (only when `now` is given): holler_place_counts holds the 60 day count and the newest record per place, nothing per week,
 * and one query per city is not allowed. So a city already listed gets its CURRENT week page when the view proves two necessary
 * conditions for the page's own 10 record threshold: 10 or more records in 60 days and a record dated since this Monday. Earlier weeks
 * are not listed (the view cannot say which of them reach 10); they stay reachable from the city and weekly pages, and each page sets
 * its own noindex when its week is thin.
 */
export function buildEntries(input: { places: PlaceCounts; trades: TradeLive[]; now?: number; /** Round 43: list /coverage and /es/coverage (HOLLER_COVERAGE_MAP_ENABLED). */ coverage?: boolean; /** Round 47: /request gets its /es/request twin (HOLLER_REQUESTS_V2). */ requestsV2?: boolean }): SitemapEntry[] {
  const { places, trades, now, coverage = false, requestsV2 = false } = input;
  const { slugs } = selectIndexableCities(places);
  const bySlug = new Map(CITIES.map((c) => [c.slug, c]));

  // The pages that exist in English and Spanish: both languages are listed, each with the same hreflang set (lib/i18n/seo.ts).
  const pair = (p: Pick<EsPair, 'en' | 'es'> | { en: string; es: string }) => ({
    languages: { en: absoluteUrl(p.en), es: absoluteUrl(p.es), 'x-default': absoluteUrl(p.en) },
  });
  const withPair = (e: SitemapEntry, i: number): SitemapEntry => ({ ...e, alternates: pair(ES_PAIRS[i]) });
  const pricingPair = ES_PAIRS[2];

  const entries: SitemapEntry[] = [
    withPair(entry('/', 'weekly', 1), 0),
    withPair(entry(ES_PAIRS[0].es, 'weekly', 0.8), 0),
    withPair(entry('/check', 'weekly', 0.8), 1),
    withPair(entry(ES_PAIRS[1].es, 'weekly', 0.7), 1),
    entry('/about', 'monthly', 0.5),
    entry('/for', 'weekly', 0.8),
    entry('/local', 'daily', 0.8),
    entry('/guides', 'monthly', 0.7),
    entry('/faq', 'monthly', 0.6),
    entry('/data', 'daily', 0.6),
    { ...entry('/pricing', 'monthly', 0.7), alternates: pair(pricingPair) },
    requestsV2 ? { ...entry('/request', 'monthly', 0.5), alternates: pair({ en: '/request', es: '/es/request' }) } : entry('/request', 'monthly', 0.5),
    entry('/delete-account', 'monthly', 0.1),
  ];
  // Spanish pricing and account pages (round 18 ES). The English sign-up, log-in and password pages are noindex, so only the Spanish
  // side is listed; /es/reset is noindex and left out (ES_SITEMAP_PAIRS).
  for (const p of ES_SITEMAP_PAIRS.filter((x) => x !== ES_PAIRS[0] && x !== ES_PAIRS[1])) entries.push({ ...entry(p.es, 'monthly', p === pricingPair ? 0.6 : 0.3), alternates: pair(p) });
  // Round 43: the coverage map and its Spanish twin, each with the pair's hreflang set, only while the switch is on (off: not listed).
  if (coverage) {
    const cov = { en: COVERAGE_PATH, es: COVERAGE_PATH_ES };
    entries.push({ ...entry(COVERAGE_PATH, 'daily', 0.6), alternates: pair(cov) }, { ...entry(COVERAGE_PATH_ES, 'daily', 0.5), alternates: pair(cov) });
  }
  // Round 47: the Spanish request page, with the pair's hreflang set, only while HOLLER_REQUESTS_V2 is on (off: not listed).
  if (requestsV2) entries.push({ ...entry('/es/request', 'monthly', 0.4), alternates: pair({ en: '/request', es: '/es/request' }) });
  // A guide's lastmod is its own reviewed date, a constant in the guide data. The other new pages have no stored change time, so none is given.
  for (const g of GUIDES) entries.push(entry(guidePath(g.slug), 'monthly', 0.7, toDate(g.lastReviewed)));
  for (const s of STATES) {
    const cities = citiesInState(s.code);
    if (cities.length === 0) continue;
    entries.push(entry(`/local/${s.slug}`, 'daily', 0.7, maxDate(cities.map((c) => places.latest[c.slug]))));
  }
  for (const t of trades) {
    if (!isTradeIndexable(t.count)) continue;
    entries.push(entry(tradePath(t.id), 'daily', 0.6, toDate(t.latestAt)));
  }
  for (const slug of slugs) {
    const c = bySlug.get(slug);
    if (!c) continue;
    entries.push(entry(cityPath(c), 'daily', 0.6, toDate(places.latest[slug])));
  }
  if (now !== undefined) {
    const monday = mondayOf(now);
    for (const slug of slugs) {
      const c = bySlug.get(slug);
      const latest = places.latest[slug];
      if (!c || !latest || (places.counts[slug] ?? 0) < WEEK_INDEX_MIN || Date.parse(latest) < monday) continue;
      entries.push(entry(weekPath(cityPath(c), isoDay(monday)), 'daily', 0.5, toDate(latest)));
    }
  }
  return entries;
}

export async function buildSitemapEntries(): Promise<SitemapEntry[]> {
  'use cache';
  const places = await loadPlaceCounts();
  const live = await Promise.all(CATEGORIES.map((c) => loadTradeSignals(c.id)));
  // An explicit outer lifetime wins over the shorter ones inside the loaders, so it is chosen after the reads:
  // a failed read is remembered for a minute, a good one for 6 hours.
  const healthy = places.ok && live.every((l) => l.ok);
  cacheLife(healthy ? { stale: 300, revalidate: 21600, expire: 86400 } : { stale: 60, revalidate: 60, expire: 300 });
  const trades: TradeLive[] = live.map((l) => ({
    id: l.trade,
    count: l.items.length,
    // lastmod must not be in the future: skip events that have not started.
    latestAt: newestPast(l.items.map((i) => i.occurredAt)),
  }));
  return buildEntries({ places, trades, now: Date.now(), coverage: coverageMapEnabled(), requestsV2: requestsV2Enabled() });
}
