import type { ReactNode } from 'react';
import { BODY_TEXT, PAGE_BOX } from '../grid';
import { Notice } from '../notice';
import { CoverageExplorer } from './coverage-explorer';
import type { CoverageView } from '@/lib/coverage/view';
import { US_STATE_PATHS } from '@/lib/coverage/us-states';
import { localizeDate, t, type Lang } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/seo/view';

/**
 * Round 43: the body of /coverage and /es/coverage (server component). The header band, the counts and the "checked" line are plain
 * server HTML, so the page reads and indexes without JavaScript; the map, the filters, the panel and the list are CoverageExplorer, which
 * is server-rendered too and only gains its buttons in the browser.
 */
/**
 * `after` (round 49, HOLLER_SOURCES_SHOWCASE): "What Holler reads here" for each launch market, under the map and the list. Absent, the
 * page is what it was.
 */
export function CoverageBody({ view, lang, after }: { view: CoverageView; lang: Lang; after?: ReactNode }) {
  const { totals } = view;
  const n = (one: Parameters<typeof t>[1], many: Parameters<typeof t>[1], v: number) => t(lang, v === 1 ? one : many);
  const stats: { value: number; label: string }[] = [
    { value: totals.live, label: n('covmap.stat.live_one', 'covmap.stat.live_many', totals.live) },
    { value: totals.feeds, label: n('covmap.stat.feeds_one', 'covmap.stat.feeds_many', totals.feeds) },
    { value: totals.soon, label: n('covmap.stat.soon_one', 'covmap.stat.soon_many', totals.soon) },
    ...(totals.bids > 0 ? [{ value: totals.bids, label: n('covmap.stat.bids_one', 'covmap.stat.bids_many', totals.bids) }] : []),
  ];
  const shading = view.liveStates.filter((c) => US_STATE_PATHS[c]).map((code) => ({ code, d: US_STATE_PATHS[code] }));
  return (
    <main id="main" className={`w-full flex-1 ${BODY_TEXT}`}>
      <div className="on-brand bg-brand">
        <div className={`${PAGE_BOX} pb-10 pt-6 md:pb-14 md:pt-10`}>
          <p className="eyebrow mb-3">{t(lang, 'covmap.eyebrow')}</p>
          <h1 className="max-w-[22ch] text-5xl sm:text-6xl md:text-7xl">{t(lang, 'covmap.h1')}</h1>
          <p className="mt-4 max-w-2xl text-lg text-on-brand-muted">{t(lang, 'covmap.lead')}</p>
          <dl className="mt-8 grid grid-cols-2 gap-3 sm:flex sm:flex-wrap">
            {stats.map((s) => (
              <div key={s.label} className="flex flex-col-reverse gap-1 rounded-card border border-brand-line px-4 py-3 sm:flex-row-reverse sm:items-baseline sm:justify-end sm:gap-2">
                <dt className="text-sm text-on-brand-muted">{s.label}</dt>
                <dd className="font-display text-4xl leading-none">{s.value.toLocaleString(lang === 'es' ? 'es-US' : 'en-US')}</dd>
              </div>
            ))}
            <div className="col-span-2 flex flex-col-reverse gap-1 rounded-card bg-signal px-4 py-3 text-ink sm:flex-row-reverse sm:items-baseline sm:justify-end sm:gap-2">
              <dt className="text-sm">{t(lang, 'covmap.stat.weather_sub')}</dt>
              <dd className="font-display text-4xl leading-none">{t(lang, 'covmap.stat.weather')}</dd>
            </div>
          </dl>
        </div>
      </div>
      <div className={`${PAGE_BOX} pb-20 pt-8`}>
        {view.statusKnown ? (
          <p className="mb-6 text-sm text-muted">{t(lang, 'covmap.asof', { time: checkedAt(view.asOf, lang) })}</p>
        ) : (
          <div className="mb-6">
            <Notice tone="warn" role="status">
              {t(lang, 'covmap.unknown')}
            </Notice>
          </div>
        )}
        <CoverageExplorer view={view} shading={shading} />
        <p className="mt-10 max-w-3xl border-t border-line pt-5 text-sm text-muted">{t(lang, 'covmap.foot')}</p>
      </div>
      {after}
    </main>
  );
}

/** "Dec 2, 15:30 UTC", or "2 dic, 15:30 UTC" in Spanish. */
export function checkedAt(iso: string, lang: Lang): string {
  const en = fmtDateTime(iso);
  if (lang === 'en') return en;
  const m = /^([A-Z][a-z]{2} \d{1,2}), (.*)$/.exec(en);
  return m ? `${localizeDate(m[1], lang)}, ${m[2]}` : en;
}
