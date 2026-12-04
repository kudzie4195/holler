import { tradeInSentence, tradeLabel } from '@/lib/check/trades';
import { metroFor } from '@/lib/geo/metros';
import { hasKey, t, type DictKey, type Lang } from '@/lib/i18n';
import { BID_TRADE_RULES } from '@/lib/signals/bid-trades';
import { SIGNAL_TRADES } from '@/lib/signals/capabilities';
import { CATEGORY_IDS, type CategoryId } from '@/lib/signals/categories';
import { SALE_TRADES } from '@/lib/signals/adapters/sales';
import { sourceAttribution } from '@/lib/signals/source-attribution';
import { isLaunchMarket, SHOWCASE_GROUPS, SHOWCASE_STATUSES, type MarketId, type ShowcaseGroup, type ShowcaseSource, type ShowcaseStatus } from './model';

/**
 * Round 49: "What Holler reads here" worded for one language (lib/showcase/model.ts gives the sources). Server only; the words are resolved
 * here, so the component carries no dictionary.
 *
 * Trades per kind come from the rule tables the engine itself uses, never typed here: lib/signals/capabilities.ts SIGNAL_TRADES for
 * permits, 311 requests, violations, inspections, new businesses and event permits; the sale adapter's SALE_TRADES for property sales; the
 * city bid rules (BID_TRADE_RULES) for open bids. A kind with no table lists no trades.
 */

/** How many trade names a kind shows before "and N more". */
export const TRADES_SHOWN = 8;

const SIGNAL_OF: Partial<Record<ShowcaseGroup, keyof typeof SIGNAL_TRADES>> = {
  permit: 'permit',
  '311': '311',
  violation: 'violation',
  inspection: 'inspection',
  business: 'business',
  event: 'event-permit',
};

/** The trades a kind of record is useful for, in the trade list's order. */
export function groupTrades(group: ShowcaseGroup): CategoryId[] {
  let list: readonly CategoryId[] = [];
  const sig = SIGNAL_OF[group];
  if (sig) list = SIGNAL_TRADES[sig];
  else if (group === 'sale') list = Object.values(SALE_TRADES).flat();
  else if (group === 'bid') list = BID_TRADE_RULES.flatMap((r) => r.trades);
  const set = new Set(list);
  return CATEGORY_IDS.filter((c) => set.has(c));
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** "Building permits (City of Chicago)"; a label of another shape is shown as it is. */
export function plainName(s: Pick<ShowcaseSource, 'parts' | 'label'>, lang: Lang): string {
  if (!s.parts) return s.label;
  const pubKey = `show.pub.${slug(s.parts.place)}`;
  const place = hasKey(pubKey) ? t(lang, pubKey as DictKey) : s.parts.place;
  const type = t(lang, s.parts.typeKey);
  return t(lang, 'show.name', { type: type.charAt(0).toUpperCase() + type.slice(1), place });
}

export interface ShowcaseRow {
  id: string;
  name: string;
  status: ShowcaseStatus;
  statusLabel: string;
  late: string | null;
  href: string | null;
  records: string | null;
}

export interface ShowcaseGroupView {
  group: ShowcaseGroup;
  title: string;
  trades: string | null;
  rows: ShowcaseRow[];
}

export interface MarketView {
  market: MarketId;
  anchor: string;
  heading: string;
  headingShort: string;
  lead: string;
  leadCompact: string;
  groups: ShowcaseGroupView[];
  /** Statuses that appear, each with its plain meaning, for the legend. */
  legend: { status: ShowcaseStatus; label: string; meaning: string }[];
  attributions: string[];
  sourceWord: string;
  empty: string | null;
}

function safeHref(u: string): string | null {
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString() : null;
  } catch {
    return null;
  }
}

export function marketName(market: MarketId, lang: Lang): string {
  return t(lang, `show.market.${market}` as DictKey);
}

export function marketView(market: MarketId, sources: readonly ShowcaseSource[], lang: Lang): MarketView {
  const name = marketName(market, lang);
  const nf = (n: number) => n.toLocaleString(lang === 'es' ? 'es-US' : 'en-US');
  const groups: ShowcaseGroupView[] = [];
  for (const g of SHOWCASE_GROUPS) {
    const list = sources.filter((s) => s.group === g);
    if (list.length === 0) continue;
    const trades = groupTrades(g).map((id) => tradeLabel(id, lang));
    const shown = trades.slice(0, TRADES_SHOWN).map((x, i) => (i === 0 ? x : tradeInSentence(x)));
    const tradesLine =
      trades.length === 0
        ? null
        : t(lang, 'show.helps', {
            trades: trades.length > TRADES_SHOWN ? t(lang, 'show.helps_more', { trades: shown.join(', '), n: trades.length - TRADES_SHOWN }) : shown.join(', '),
          });
    groups.push({
      group: g,
      title: t(lang, `show.group.${g}` as DictKey),
      trades: tradesLine,
      rows: list.map((s) => ({
        id: s.id,
        name: plainName(s, lang),
        status: s.status,
        statusLabel: t(lang, `show.status.${s.status}` as DictKey),
        late: s.late ? t(lang, 'show.late') : null,
        href: safeHref(s.url),
        records: s.records14d === null ? null : s.records14d === 1 ? t(lang, 'show.records_one') : t(lang, 'show.records_many', { n: nf(s.records14d) }),
      })),
    });
  }
  const present = SHOWCASE_STATUSES.filter((st) => sources.some((s) => s.status === st));
  const attributions = [...new Set(sources.map((s) => sourceAttribution(s.id, lang)).filter((x): x is string => !!x))];
  return {
    market,
    anchor: `reads-${market}`,
    heading: t(lang, 'show.h', { market: name }),
    headingShort: t(lang, 'show.h_short', { market: name }),
    lead: t(lang, 'show.lead', { market: name }),
    leadCompact: t(lang, 'show.lead_compact'),
    groups,
    legend: present.map((st) => ({ status: st, label: t(lang, `show.status.${st}` as DictKey), meaning: t(lang, `show.legend.${st}` as DictKey) })),
    attributions,
    sourceWord: t(lang, 'show.source'),
    empty: sources.length === 0 ? t(lang, 'show.empty') : null,
  };
}

/** The launch market a point is in (a ZIP or a city), or null. */
export function marketAt(lat: number, lon: number, state: string): MarketId | null {
  const m = metroFor(lat, lon, state);
  return isLaunchMarket(m) ? m : null;
}
