import { localSourceCentres, isServedZip } from '@/lib/check/coverage';
import { placeCoverage } from '@/lib/check/cells';
import { CHECK_RADIUS_MI } from '@/lib/check/scope';
import { tradeLabel } from '@/lib/check/trades';
import { LOCAL_BID_SOURCES, placeOf as localBidPlace } from '@/lib/firecrawl/local-sources';
import { cityBySlug, cityPath, lookupPlaceByName, lookupZip, nearestCity, type City } from '@/lib/geo';
import { METROS } from '@/lib/geo/metros';
import { t, type DictKey, type Lang } from '@/lib/i18n';
import { sourceInfo } from '@/lib/seo/sources';
import { BID_DATASETS } from '@/lib/signals/adapters/city-bids';
import { bidsEnabled, localBidsEnabled } from '@/lib/signals/bid-sources';
import { enabledDatasets } from '@/lib/signals/capabilities';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { FEED_KINDS, type CoverageInputs, type CoverageModel, type CoveragePlace, type FeedGroup, type FeedInput, type FeedKind, type PlaceType } from './model';

/**
 * Round 43: everything the /coverage page shows, worded for one language. Server only (the feed registry and the ZIP table); no database
 * and no clock here (lib/coverage/load.ts reads the source states). The words are resolved here and handed to the client component as
 * plain strings, so the browser bundle carries no dictionary.
 */

/** Feed list, bid list and the switch, read from the code (the same lists /check reads). */
export function coverageInputs(states: CoverageInputs['states'], now: number): CoverageInputs {
  const kindOf = new Map<string, string>(enabledDatasets().map((d) => [d.id, d.subtype]));
  const isKind = (k: string | undefined): k is FeedKind => !!k && (FEED_KINDS as readonly string[]).includes(k) && k !== 'bid';
  const feeds: FeedInput[] = [];
  for (const c of localSourceCentres()) {
    const k = kindOf.get(c.id);
    if (isKind(k)) feeds.push({ id: c.id, city: c.city, state: c.state, kind: k, lat: c.lat, lon: c.lon });
  }
  const probation = new Set(ALL_ADAPTERS.filter((a) => a.probation).map((a) => a.id));
  const registered = new Set(ALL_ADAPTERS.map((a) => a.id));
  const bids: CoverageInputs['bids'][number][] = [];
  for (const d of BID_DATASETS) {
    if (!d.verified || !registered.has(d.id)) continue;
    // The city's centre, as the bid adapter places a row (the city table, else the ZIP table's point for the name: "New York").
    const c = cityBySlug(`${d.city.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${d.state.toLowerCase()}`) ?? lookupPlaceByName(d.city, d.state);
    if (c) bids.push({ id: d.id, city: d.city, state: d.state, kind: 'bid', lat: c.lat, lon: c.lon, probation: probation.has(d.id) });
  }
  // The Atlanta-area agency pages have their own switch on top of the bid switch (lib/signals/bid-sources.ts LOCAL_BIDS_FLAG).
  for (const s of localBidsEnabled() ? LOCAL_BID_SOURCES : []) {
    if (!registered.has(s.id)) continue;
    const p = localBidPlace(s);
    if (p) bids.push({ id: s.id, city: s.placeLabel, state: s.state, kind: 'bid', lat: p.lat, lon: p.lon, probation: probation.has(s.id) });
  }
  return { feeds, bids, bidsOn: bidsEnabled(), states, now };
}

export interface ReadArea {
  /** Empty when it is the place itself. */
  area: string;
  href: string | null;
  behind: boolean;
}

export interface PlaceView {
  key: string;
  type: PlaceType;
  /** "Atlanta area, GA" */
  title: string;
  x: number;
  y: number;
  localFeeds: number;
  groups: FeedGroup[];
  states: string[];
  status: string;
  pinLabel: string;
  reads: { kind: FeedKind; label: string; areas: ReadArea[] }[];
  /** One line for the list: the kinds of records read here. */
  readsLine: string;
  liveTrades: string[];
  /** "3 more trades are limited here.", or null. */
  limitedLine: string | null;
  /** The body line of a coming-next or bids-only place. */
  body: string | null;
  checkHref: string;
  checkLabel: string;
  cityHref: string | null;
  cityLabel: string | null;
}

export interface CoverageWords {
  mapLabel: string;
  filters: string;
  show: string;
  records: string;
  layerLive: string;
  layerSoon: string;
  groups: Record<FeedGroup | 'all', string>;
  legendLive: string;
  legendSoon: string;
  legendBids: string;
  legendState: string;
  pick: string;
  pickBody: string;
  everywhere: string;
  nws: string;
  spc: string;
  close: string;
  readsH: string;
  tradesH: string;
  tradesNone: string;
  plus: string;
  behind: string;
  source: string;
  ctaCheck: string;
  checkHref: string;
  listH: string;
  countOne: string;
  countMany: string;
  search: string;
  searchPh: string;
  colPlace: string;
  colStatus: string;
  colReads: string;
  colTrades: string;
  colCheck: string;
  showOnMap: string;
  empty: string;
  none: string;
}

export interface CoverageView {
  lang: Lang;
  places: PlaceView[];
  totals: CoverageModel['totals'];
  liveStates: string[];
  statusKnown: boolean;
  asOf: string;
  words: CoverageWords;
}

const KIND_KEY: Record<FeedKind, DictKey> = {
  permit: 'covmap.kind.permit',
  '311': 'covmap.kind.311',
  violation: 'covmap.kind.violation',
  inspection: 'covmap.kind.inspection',
  business: 'covmap.kind.business',
  'event-permit': 'covmap.kind.event-permit',
  bid: 'covmap.kind.bid',
};

/** The city a place's offer is read at: the metro's core city, else the nearest city to the pin. The same point the city page asks. */
export function coreCity(p: Pick<CoveragePlace, 'metro' | 'lat' | 'lon'>): City | null {
  const m = p.metro ? METROS.find((x) => x.id === p.metro) : undefined;
  if (m) return cityBySlug(m.cities[0]) ?? null;
  return nearestCity(p.lat, p.lon, CHECK_RADIUS_MI);
}

/**
 * The ZIP each place's "Check ZIP" button fills in: an ordinary residential ZIP in the core city, near its centre. Written out because
 * the ZIP table (the zipcodes package) does not say which codes are PO boxes or single-building codes, and its first match for a city name
 * is often one (30301, 60290, 73301 IRS, 77001, 33101). tests/coverage-map/model.test.ts holds every entry to the rule: a real ZIP of
 * that city, within 10 miles of it, and the same /check answer as the city's own point for every trade. A place whose city is not here
 * links the plain check, never a guessed ZIP.
 */
export const CHECK_ZIP: Readonly<Record<string, string>> = {
  'atlanta-ga': '30312',
  'chicago-il': '60608',
  'new-york-city-ny': '10025',
  'austin-tx': '78702',
  'san-francisco-ca': '94110',
  'washington-dc': '20002',
  'cambridge-ma': '02139',
  'cincinnati-oh': '45206',
  'los-angeles-ca': '90026',
  'new-orleans-la': '70119',
  'orlando-fl': '32803',
  'baton-rouge-la': '70806',
  'buffalo-ny': '14213',
  'dallas-tx': '75204',
  'kansas-city-mo': '64111',
  'charlotte-nc': '28205',
  'norfolk-va': '23508',
  'oakland-ca': '94610',
  'raleigh-nc': '27608',
  'seattle-wa': '98103',
  'houston-tx': '77007',
  'miami-fl': '33135',
  'philadelphia-pa': '19146',
  'phoenix-az': '85006',
};

/** /check (or /es/check) with the city's ZIP filled in, when that ZIP gives the same answer as the place; else the plain check. */
export function checkHrefFor(city: City | null, type: PlaceType, lang: Lang): { href: string; zip: string | null } {
  const base = lang === 'es' ? '/es/check' : '/check';
  const zip = city ? CHECK_ZIP[city.slug] : undefined;
  const place = zip ? lookupZip(zip) : null;
  if (!place || place.state !== city?.state) return { href: base, zip: null };
  // A live place's link must land on a ZIP the check serves; a coming-next place's on one it does not (the waitlist answer).
  if (isServedZip(place) !== (type === 'live')) return { href: base, zip: null };
  return { href: `${base}?zip=${place.zip}`, zip: place.zip };
}

export function placeView(p: CoveragePlace, lang: Lang): PlaceView {
  const stateLabel = p.states.join(', ');
  // "Atlanta area, GA"; a metro whose label already names its state ("Washington, DC") gets no second one.
  const title = p.metro ? `${t(lang, 'covmap.metro', { metro: p.name })}${p.name.includes(',') ? '' : `, ${stateLabel}`}` : `${p.name}, ${stateLabel}`;
  const reads: PlaceView['reads'] = [];
  for (const kind of p.kinds) {
    const areas: ReadArea[] = [];
    for (const f of p.feeds.filter((x) => x.kind === kind)) {
      const href = sourceInfo(f.id).homeUrl ?? null;
      // A city's own feeds need no name; in a metro every feed says where it is from. One entry per area (Cobb County has three layers).
      const area = !p.metro && f.area === p.name ? '' : f.area;
      const same = areas.find((a) => a.area === area);
      if (same) {
        same.behind = same.behind && f.behind;
        same.href ??= href;
        continue;
      }
      areas.push({ area, href, behind: f.behind });
    }
    reads.push({ kind, label: t(lang, KIND_KEY[kind]), areas });
  }
  const city = p.type === 'soon' || p.type === 'live' ? coreCity(p) : null;
  let liveTrades: string[] = [];
  let limitedLine: string | null = null;
  if (p.type === 'live' && city) {
    const pc = placeCoverage(city, isServedZip({ lat: city.lat, lon: city.lon, state: city.state }));
    liveTrades = pc.live.map((id) => tradeLabel(id, lang));
    const n = pc.limited.length;
    // "N more trades" only after a list of live ones; with none live, "N trades".
    const more = liveTrades.length > 0;
    limitedLine = n === 0 ? null : t(lang, n === 1 ? (more ? 'covmap.limited_one' : 'covmap.limited_all_one') : more ? 'covmap.limited_many' : 'covmap.limited_all_many', { n });
  }
  const check = checkHrefFor(city, p.type, lang);
  const status = t(lang, p.type === 'live' ? 'covmap.status.live' : p.type === 'soon' ? 'covmap.status.soon' : 'covmap.status.bids');
  const pinLabel =
    p.type === 'live'
      ? t(lang, p.localFeeds === 1 ? 'covmap.pin.live_one' : 'covmap.pin.live_many', { place: title, n: p.localFeeds })
      : t(lang, p.type === 'soon' ? 'covmap.pin.soon' : 'covmap.pin.bids', { place: title });
  return {
    key: p.key,
    type: p.type,
    title,
    x: p.x,
    y: p.y,
    localFeeds: p.localFeeds,
    groups: p.groups,
    states: p.states,
    status,
    pinLabel,
    reads,
    readsLine: p.type === 'soon' && reads.length === 0 ? t(lang, 'covmap.soon_reads') : reads.map((r) => r.label).join(', '),
    liveTrades,
    limitedLine,
    body: p.type === 'soon' ? t(lang, 'covmap.soon_body') : p.type === 'bids' ? t(lang, 'covmap.bids_body') : null,
    checkHref: check.href,
    checkLabel: check.zip ? t(lang, 'covmap.cta.zip', { zip: check.zip }) : t(lang, 'covmap.cta.check'),
    cityHref: p.type === 'live' && city ? cityPath(city) : null,
    cityLabel: p.type === 'live' && city ? t(lang, 'covmap.city_page', { city: city.name }) : null,
  };
}

export function coverageWords(lang: Lang): CoverageWords {
  const w = (k: DictKey) => t(lang, k);
  return {
    mapLabel: w('covmap.map_label'),
    filters: w('covmap.filters'),
    show: w('covmap.show'),
    records: w('covmap.records'),
    layerLive: w('covmap.layer.live'),
    layerSoon: w('covmap.layer.soon'),
    groups: {
      all: w('covmap.group.all'),
      permit: w('covmap.group.permit'),
      civic: w('covmap.group.civic'),
      business: w('covmap.group.business'),
      event: w('covmap.group.event'),
      bid: w('covmap.group.bid'),
    },
    legendLive: w('covmap.legend.live'),
    legendSoon: w('covmap.legend.soon'),
    legendBids: w('covmap.legend.bids'),
    legendState: w('covmap.legend.state'),
    pick: w('covmap.panel.pick'),
    pickBody: w('covmap.panel.pick_body'),
    everywhere: w('covmap.panel.everywhere'),
    nws: w('covmap.panel.nws'),
    spc: w('covmap.panel.spc'),
    close: w('covmap.panel.close'),
    readsH: w('covmap.reads_h'),
    tradesH: w('covmap.trades_h'),
    tradesNone: w('covmap.trades_none'),
    plus: w('covmap.plus'),
    behind: w('covmap.behind'),
    source: w('covmap.source'),
    ctaCheck: w('covmap.cta.check'),
    checkHref: lang === 'es' ? '/es/check' : '/check',
    listH: w('covmap.list_h'),
    countOne: w('covmap.count_one'),
    countMany: w('covmap.count_many'),
    search: w('covmap.search'),
    searchPh: w('covmap.search_ph'),
    colPlace: w('covmap.col.place'),
    colStatus: w('covmap.col.status'),
    colReads: w('covmap.col.reads'),
    colTrades: w('covmap.col.trades'),
    colCheck: w('covmap.col.check'),
    showOnMap: w('covmap.show_on_map'),
    empty: w('covmap.empty'),
    none: w('covmap.none'),
  };
}

/** The view for a language from a model (pure apart from the code tables; the tests call it). */
export function coverageView(model: CoverageModel, lang: Lang, asOf: string): CoverageView {
  return {
    lang,
    places: model.places.map((p) => placeView(p, lang)),
    totals: model.totals,
    liveStates: model.liveStates,
    statusKnown: model.statusKnown,
    asOf,
    words: coverageWords(lang),
  };
}
