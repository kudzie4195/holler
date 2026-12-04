// Round 50: shared fixtures for the hardening tests. Fake records with fixed ids and times, so a page renders the same way every run.
import type { PlaceData, SectionItem } from '@/lib/seo/summarize';
import type { WeekData } from '@/lib/seo/week-data';

export const AS_OF = '2026-11-30T15:00:00.000Z';

/** n records in one section, newest first, ids from base. */
export function items(section: string, n: number, base: number): SectionItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: base + i,
    source: section === 'permits' ? 'socrata-atlanta-permits' : 'nws',
    kind: section === 'permits' ? 'permit' : 'weather_alert',
    title: `${section} record ${i + 1}`,
    summary: `Summary ${i + 1} | 100 block of Main St`,
    url: `https://data.example.gov/${section}/${base + i}`,
    severity: 2,
    occurredAt: new Date(Date.parse(AS_OF) - (i + 1) * 3_600_000).toISOString(),
    expiresAt: null,
  }));
}

export function placeData(slug = 'atlanta-ga'): PlaceData {
  const permits = items('permits', 8, 1000);
  return {
    ok: true,
    slug,
    asOf: AS_OF,
    total: 40,
    sections: { permits },
    counts: { permits: 40 },
    windowCounts: { permits: 40 },
    weekCounts: { permits: 12 },
    pastWeekCounts: { permits: 12 },
    pastWeekExact: true,
    weekTrades: [{ id: 'roofing', count: 12, kinds: ['permit'] }],
    windowTrades: [{ id: 'roofing', count: 40, kinds: ['permit'] }],
    sources: ['socrata-atlanta-permits'],
    earliestAt: '2026-10-01T00:00:00.000Z',
    latestAt: AS_OF,
  } as PlaceData;
}

export function weekData(slug = 'atlanta-ga', weekIso = '2026-11-23'): WeekData {
  const permits = items('permits', 25, 2000);
  return {
    valid: true,
    ok: true,
    slug,
    weekIso,
    startMs: Date.parse(`${weekIso}T00:00:00.000Z`),
    current: false,
    asOf: AS_OF,
    total: 60,
    sections: { permits },
    counts: { permits: 60 },
    sources: ['socrata-atlanta-permits'],
    truncated: false,
    prev: '2026-11-16',
    next: '2026-11-30',
  };
}
