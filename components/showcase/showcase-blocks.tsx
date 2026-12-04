import { checkedAt } from '@/components/coverage/coverage-page';
import { PAGE_BOX } from '@/components/grid';
import { Notice } from '@/components/notice';
import { COVERAGE_PATH, COVERAGE_PATH_ES, coverageMapEnabled } from '@/lib/coverage/switch';
import { t, type Lang } from '@/lib/i18n';
import { showcaseFrom, type ShowcaseData } from '@/lib/showcase/load';
import { LAUNCH_MARKETS, type MarketId } from '@/lib/showcase/model';
import { marketView } from '@/lib/showcase/view';
import { MarketSources, MarketSourcesCompact } from './sources-showcase';

/**
 * Round 49: the blocks, from data the page loaded (lib/showcase/load.ts loadShowcaseData). Pages load and render them only while
 * HOLLER_SOURCES_SHOWCASE is on (lib/showcase/switch.ts), so with the switch off nothing here runs and no state is read. When the states
 * cannot be read, the full block says so and the compact one renders nothing: no state, no claim.
 */

/** /coverage and /es/coverage: every launch market, one section each. */
export function CoverageShowcase({ lang, data }: { lang: Lang; data: ShowcaseData }) {
  const byMarket = data.states ? showcaseFrom(data) : null;
  return (
    <div className={`${PAGE_BOX} border-t border-line pb-20 pt-12`} data-showcase="coverage">
      {!byMarket ? (
        <Notice tone="warn" role="status">
          {t(lang, 'show.unknown')}
        </Notice>
      ) : (
        <div className="flex flex-col gap-16">
          {LAUNCH_MARKETS.map((m) => (
            <MarketSources key={m} view={marketView(m, byMarket[m], lang)} asOf={t(lang, 'show.asof', { time: checkedAt(data.asOf, lang) })} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The city pages and /check: one market, compact, with a link to the full list on /coverage when that page is on. */
export function CompactShowcase({ market, lang, headingId, data }: { market: MarketId; lang: Lang; headingId: string; data: ShowcaseData }) {
  if (!data.states) return null;
  const view = marketView(market, showcaseFrom(data)[market], lang);
  const more = coverageMapEnabled() ? { href: `${lang === 'es' ? COVERAGE_PATH_ES : COVERAGE_PATH}#${view.anchor}`, label: t(lang, 'show.see_all') } : null;
  return <MarketSourcesCompact view={view} more={more} headingId={headingId} />;
}
