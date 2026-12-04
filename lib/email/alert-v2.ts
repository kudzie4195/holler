/**
 * Round 40 (HOLLER_ALERT_CARDS_V2): the redesigned alert email. Pure: no database, no network, no clock but `now`. Built from the same
 * DigestItem the old digest takes (lib/email/templates.ts), plus what the notify route already holds for each match (distance, area,
 * keyword) and two facts about the member (first alert or not, trial day). With the switch off this file is never called.
 *
 * The approved design (round 39 canvas, Main / Day2 / Week2 / SoloPro):
 *  - every card: a tag (kind and key date), freshness and distance, the place as the headline, the one value line we hold (job value,
 *    buyer and due date, or what the record says), the business the record names, ONE primary button and at most one secondary;
 *  - at most two full cards per kind; the rest of that kind is one line of places plus "See all N on your matches page";
 *  - violations and 311 requests fold into one footer line when a permit or a bid is in the email;
 *  - one honesty line in the footer, one sentence per kind shown;
 *  - stage: the first alert ever says so and explains how to use it; a later one says "New since <last alert>", lists still-open bids
 *    from earlier alerts as one line each, and says when nothing else is new;
 *  - Pro: an area tag when the member has more than one area, and keyword-watch matches in their own block.
 *
 * Privacy as in the old digest: an exact street address only for a building permit (digestPlace), a block for everything else, no
 * person's name (the only names are business contacts from lib/outreach), no phone or email of record (a listing phone prints only when
 * the old digest prints it too). Every link is a route that exists today or an https link built by lib/outreach/links.ts.
 */
import { formatDueDate, daysLeftText } from '../signals/bid-card';
import { isStageUpdate, stageUpdateMeta } from '../signals/stage';
import { buildLink } from '../outreach/links';
import { localizeDate, t, type DictKey, type Lang } from '../i18n';
import { tradeLabel } from '../check/trades';
import { postalFooterHtml, postalFooterText } from '../legal/email-footer';
import type { BriefFamily } from '../signals/brief';
import {
  contactHtml,
  contactParts,
  contactText,
  digestAction,
  digestBrief,
  digestOrder,
  digestPlace,
  digestWhat,
  displayTitle,
  escapeHtml,
  familyOf,
  noDash,
  safeUrl,
  timeAgo,
  type DigestItem,
  type Rendered,
} from './templates';
import { EMAIL_COLORS as C, EMAIL_FONTS as F, EMAIL_STYLE as S, cardTableHtml, chipHtml, digestDarkModeCss, wrapOpen, WRAP_CLOSE } from './theme';
import { localDay, wallClock } from './member-time';

/** A DigestItem plus what the notify route knows about the match. */
export interface AlertV2Item extends DigestItem {
  /** holler_matches.distance_mi (null for a record whose point is a stand-in). */
  distanceMi?: number | null;
  /** A stand-in point's distance from the member's nearest area, whole miles: printed "about N mi". */
  approxMi?: number | null;
  /** True for a record matched through the approximate-location reach (radius + 15 mi) that lies past the member's own radius. */
  countyWide?: boolean;
  /** Pro with more than one area: the area this record is nearest to ("60614", "Chicago 60615"). */
  areaTag?: string | null;
  /** Pro keyword-watch match (no shared trade): the keyword it matched. */
  keyword?: string | null;
  /** Bids: data.dueDate and expires_at of the record, for the tag, the subject and the calendar link. */
  dueDate?: string | null;
  expiresAt?: string | null;
}

/** A bid from an earlier alert whose due date is still ahead. */
export interface StillOpenBid {
  title: string;
  source?: string | null;
  dueDate?: string | null;
  expiresAt?: string | null;
  matchId?: number | null;
  sourceUrl?: string | null;
}

export interface AlertV2Options {
  businessName: string;
  items: AlertV2Item[];
  /** Every match this email stands for (the route passes the full count; items may be fewer). */
  totalCount?: number;
  appUrl: string;
  unsubscribeUrl: string;
  now: Date;
  lang?: Lang;
  /** First alert ever (holler_profiles.last_notified_at is null) or a later one. */
  stage: 'first' | 'later';
  /** The member's last alert email, for "New since ...". */
  lastAlertAt?: string | null;
  /** The member's time zone (lib/email/member-time.ts). */
  timeZone: string;
  /** Trial day N of trialDays, or null when not trialing. */
  trialDay?: number | null;
  trialDays?: number;
  /** "78701" or "Austin": the member's main area, for "near ...". */
  homePlace?: string | null;
  /** The member's plan-limited trades (for the new-build headline). */
  trades?: readonly string[];
  /** The member's radius, for the "Why you got it" line. */
  radiusMi?: number | null;
  stillOpen?: readonly StillOpenBid[];
  /** True when HOLLER_ALERT_PRO_TIMING batches this member's alerts (the how-to box says 7am and 4pm). */
  batched?: boolean;
  /** True when HOLLER_WEEKLY_RECAP is on (the how-to box mentions Monday). */
  recap?: boolean;
  /**
   * Round 44 (HOLLER_ACT_ON_CARD, lib/act/reminders.ts): "I'm on it" bids due within 3 days, one line each ("Due Wed: <title>"). Absent or
   * empty: nothing is added and the email is exactly what it was.
   */
  reminders?: readonly { dueDay: string; title: string; source?: string | null }[];
}

// ---- groups -------------------------------------------------------------------------------------------------------------------------

export type AlertGroup = 'bid' | 'permit' | 'storm' | 'violation' | '311' | 'request' | 'business' | 'other';

const GROUP_OF: Partial<Record<BriefFamily, AlertGroup>> = {
  'federal-bid': 'bid',
  'city-bid': 'bid',
  'school-bid': 'bid',
  'contract-ending': 'bid',
  'federal-award': 'bid',
  permit: 'permit',
  'weather-alert': 'storm',
  'storm-report': 'storm',
  disaster: 'storm',
  quake: 'storm',
  violation: 'violation',
  inspection: 'violation',
  '311': '311',
  'resident-request': 'request',
  'public-post': 'request',
  business: 'business',
  sale: 'business',
};

export function alertGroupOf(it: DigestItem): AlertGroup {
  if (it.subtype === 'bid') return 'bid';
  return GROUP_OF[familyOf(it)] ?? 'other';
}

/** Groups that fold into one footer line when a permit or a bid is in the same email. */
const LOW_GROUPS: readonly AlertGroup[] = ['violation', '311'];
export const MAX_FULL_CARDS_PER_GROUP = 2;
/** Places listed on a group's "more" line before "and N more". */
const MORE_PLACES = 6;
const STILL_OPEN_MAX = 3;

/** Trades whose work a new build plausibly needs once the house is up, and the words for it. Only these get the "may need" headline. */
const NEW_BUILD_NEED: Readonly<Record<string, DictKey>> = {
  landscaping: 'alerts.need.yard',
  'lawn-care': 'alerts.need.yard',
  fencing: 'alerts.need.fence',
  'concrete-paving': 'alerts.need.driveway',
};

const isNewBuild = (it: DigestItem) => familyOf(it) === 'permit' && /\bnew (home|construction)\b/i.test(it.title);

// ---- small words ----------------------------------------------------------------------------------------------------------------------

function upper(s: string, lang: Lang): string {
  return s.toLocaleUpperCase(lang === 'es' ? 'es' : 'en-US');
}

/** "1.2 mi" (EN) or "1,2 mi" (ES). */
function miles(n: number, lang: Lang, digits = 1): string {
  const v = digits === 0 ? String(Math.round(n)) : (Math.round(n * 10) / 10).toFixed(1);
  return lang === 'es' ? v.replace('.', ',') : v;
}

/** The distance part of a card: "1.2 mi", "about 35 mi · county-wide", or null. */
export function distanceText(it: AlertV2Item, lang: Lang): string | null {
  const parts: string[] = [];
  if (typeof it.distanceMi === 'number' && Number.isFinite(it.distanceMi)) parts.push(t(lang, 'alerts.mi', { d: miles(it.distanceMi, lang) }));
  else if (typeof it.approxMi === 'number' && Number.isFinite(it.approxMi)) parts.push(t(lang, 'alerts.about_mi', { d: miles(it.approxMi, lang, 0) }));
  if (it.countyWide) parts.push(t(lang, 'alerts.county_wide'));
  return parts.length ? parts.join(' · ') : null;
}

/** "Dec 3" in the member's language, from a plain date or an ISO instant. */
function shortDay(iso: string | null | undefined, lang: Lang): string | null {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const full = formatDueDate(iso.slice(0, 10), 'en');
  if (!full) return null;
  const short = full.replace(/, \d{4}$/, '');
  return localizeDate(short, lang);
}

/** The due date of a bid item (dueDate, else the deadline, else expires_at), as YYYY-MM-DD, or null. */
function bidDue(it: { dueDate?: string | null; deadline?: string | null; expiresAt?: string | null }): string | null {
  for (const v of [it.dueDate, it.deadline, it.expiresAt]) if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
}

/** The tag: "OPEN BID · DUE DEC 3", "NEW CONSTRUCTION PERMIT", "CODE VIOLATION · DUE DEC 5". */
export function cardTag(it: AlertV2Item, lang: Lang): string {
  const what = digestWhat(it, lang);
  const due = alertGroupOf(it) === 'bid' ? bidDue(it) : typeof it.deadline === 'string' ? it.deadline.slice(0, 10) : null;
  const day = shortDay(due, lang);
  return upper(day ? t(lang, 'alerts.tag.due', { what, date: day }) : what, lang);
}

/** A bid's own name: the title without "Open bid in <place>:" and without the buyer's place repeated in front, and without "Project". */
export function bidTitle(it: DigestItem, lang: Lang): string {
  let s = displayTitle(it, lang);
  const colon = s.indexOf(': ');
  if (colon > 0 && colon < 60 && /^(open bid|federal bid|licitaci[oó]n|early notice|planned sole source|aviso)/i.test(s)) {
    const head = s.slice(0, colon);
    s = s.slice(colon + 2);
    const place = head.replace(/^.*?\b(?:in|en)\s+/i, '').trim();
    if (place && s.toLowerCase().startsWith(place.toLowerCase() + ' ') && s.length - place.length > 12) s = s.slice(place.length + 1);
  }
  return s.replace(/\s+project$/i, '').trim();
}

/** Directions and unit words that stay in capitals when an all-caps address is set in normal case. */
const KEEP_CAPS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'US', 'FM', 'SR', 'CR', 'II', 'III', 'IV']);

/**
 * "1601 W 10TH ST" reads "1601 W 10th St"; "8900 block of SCHICK ROAD" reads "8900 block of Schick Road". Only a part written all in
 * capitals is changed (a city's own mixed case is kept); directions stay in capitals, ordinals in lower case. Display only.
 */
export function tidyCaps(s: string): string {
  if (/\p{Ll}/u.test(s.replace(/\b(?:block of|cuadra|de)\b/gi, ''))) return s;
  return s.replace(/[\p{L}\d']+/gu, (w) => {
    if (/^\d+(?:ST|ND|RD|TH)$/i.test(w)) return w.toLowerCase();
    if (/^\d/.test(w) || KEEP_CAPS.has(w.toUpperCase()) || /^(block|of|cuadra|de)$/.test(w)) return w;
    return w[0].toUpperCase() + w.slice(1).toLowerCase();
  });
}

/**
 * The record's own words when the headline is a place: "Code violation in Austin: trash or debris and overgrown yard" gives "Trash or
 * debris and overgrown yard" (the tag already says what it is and the headline where). A title that only says "<kind> in <town>" adds
 * nothing and gives null.
 */
function whatItSays(it: DigestItem, headline: string, lang: Lang): string | null {
  const title = displayTitle(it, lang);
  if (!title || title === headline) return null;
  const m = /^[^:]{3,60}?\s(?:in|en)\s[^:]{2,40}:\s*(.+)$/.exec(title);
  if (m) return m[1][0].toLocaleUpperCase() + m[1].slice(1);
  if (/^[^:]{3,60}\s(?:in|en)\s[^:]{2,40}$/.test(title)) return null;
  return title;
}

/** The card's headline: a bid's own name, a permit's exact address (with the town), else the block or place (digestPlace). */
export function cardHeadline(it: DigestItem, lang: Lang): string {
  if (alertGroupOf(it) === 'bid') return bidTitle(it, lang);
  const p = digestPlace(it, lang);
  if (p.kind === 'address') {
    const town = (it.place ?? '').split(',')[0].trim();
    const text = tidyCaps(p.text);
    return town && /\p{L}/u.test(town) && town.length <= 30 && !p.text.toLowerCase().includes(town.toLowerCase()) ? `${text}, ${town}` : text;
  }
  return p.kind === 'block' ? tidyCaps(p.text) : p.text;
}

// ---- actions --------------------------------------------------------------------------------------------------------------------------

export interface CardAction {
  href: string;
  label: string;
}

function cardLink(it: DigestItem, appUrl: string): string {
  const base = appUrl.replace(/\/$/, '');
  return typeof it.matchId === 'number' && Number.isSafeInteger(it.matchId) && it.matchId > 0 ? `${base}#card-${it.matchId}` : base;
}

/** A Google Calendar "new event" link for a bid's due day (an all-day event). A link only; nothing is fetched. */
export function calendarLink(title: string, due: string, source: string | null): string {
  const d = due.replace(/-/g, '');
  const next = new Date(`${due}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const end = next.toISOString().slice(0, 10).replace(/-/g, '');
  const params = new URLSearchParams({ action: 'TEMPLATE', text: title.slice(0, 120), dates: `${d}/${end}` });
  if (source) params.set('details', source);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * One primary action and at most one secondary, per kind:
 *  - bid: "Open the bid notice" (the record's own page); secondary "Add the due date to a calendar" when a due date is published.
 *  - permit: "Search the builder online" (a web search of the business and town) when the record names a business, else "Open the
 *    public permit"; secondary "Map" for an exact address, else the card.
 *  - violation, inspection, storm report: the card. The door hanger page takes no block or name parameter (app/app/lists/door-hanger:
 *    only ?storm=1; the business name comes from the profile), so it is the secondary, as the old digest's link was.
 *  - anything else: the old digest's own action (digestAction), with the card as secondary when that action is not the card.
 */
export function cardActions(it: AlertV2Item, appUrl: string, lang: Lang): { primary: CardAction; secondary: CardAction | null } {
  const base = appUrl.replace(/\/$/, '');
  const card: CardAction = { href: cardLink(it, appUrl), label: t(lang, 'email.act.open_card') };
  const source = safeUrl(it.sourceUrl);
  const group = alertGroupOf(it);
  const fam = familyOf(it);
  if (group === 'bid') {
    const primary = source ? { href: source, label: t(lang, 'alerts.btn.bid_notice') } : card;
    // The route never emails a bid whose due date has passed (dropHiddenBids), so a published due date is ahead of us.
    const due = bidDue(it);
    const secondary = due ? { href: calendarLink(bidTitle(it, 'en'), due, source), label: t(lang, 'alerts.btn.calendar') } : primary === card ? null : card;
    return { primary, secondary };
  }
  if (group === 'permit') {
    const place = digestPlace(it, lang);
    const town = (it.place ?? '').split(',').map((x) => x.trim());
    const search = it.contact?.name ? buildLink({ type: 'search', org: it.contact.name, city: town[0] || null, state: town[1] || null }) : null;
    const primary = search ? { href: search.href, label: t(lang, 'alerts.btn.search_builder') } : source ? { href: source, label: t(lang, 'alerts.btn.public_permit') } : card;
    const map = place.exact ? buildLink({ type: 'map', address: place.text, city: town[0] || null, state: town[1] || null }) : null;
    const secondary = map ? { href: map.href, label: t(lang, 'alerts.btn.map') } : primary === card ? null : card;
    return { primary, secondary };
  }
  if (fam === 'violation' || fam === 'inspection') return { primary: card, secondary: { href: `${base}/lists/door-hanger`, label: t(lang, 'email.act.hanger') } };
  if (fam === 'storm-report') return { primary: card, secondary: { href: `${base}/lists/door-hanger?storm=1`, label: t(lang, 'email.act.storm_hanger') } };
  const act = digestAction(it, appUrl, lang);
  return { primary: act, secondary: act.href === card.href ? null : card };
}

// ---- the parts of one card ------------------------------------------------------------------------------------------------------------

export interface CardParts {
  it: AlertV2Item;
  tag: string;
  strong: boolean;
  area: string | null;
  freshness: string;
  headline: string;
  value: string | null;
  contact: string | null;
  why: string | null;
  source: string | null;
  primary: CardAction;
  secondary: CardAction | null;
  /** Round 47 (HOLLER_REQUESTS_V2): "Asked by a resident near you" on a resident's request. Absent on every other card. */
  ask?: string;
}

export function cardParts(it: AlertV2Item, o: Pick<AlertV2Options, 'appUrl' | 'now' | 'radiusMi'>, lang: Lang): CardParts {
  const group = alertGroupOf(it);
  const br = digestBrief(it, undefined, lang);
  const headline = cardHeadline(it, lang);
  const stage = isStageUpdate({ permitStage: it.permitStage, permitStageAt: it.permitStageAt, permitStageUpdate: it.permitStageUpdate });
  const ago = stage ? (stageUpdateMeta(it.permitStageAt, lang) ?? timeAgo(it.occurredAt, o.now, lang)) : timeAgo(it.occurredAt, o.now, lang);
  const dist = distanceText(it, lang);
  // The one value line we hold: a permit's job value, a bid's buyer and due date, else what the record says (when the headline is a place).
  let value: string | null = null;
  if (group === 'permit' && br.valueLine) value = noDash(br.valueLine);
  else if (it.bidLine) value = noDash(it.bidLine);
  else if (stage && br.stageLine) value = noDash(br.stageLine);
  else value = whatItSays(it, headline, lang);
  const contact = contactParts(it, lang)?.text ?? null;
  const why = it.countyWide ? t(lang, 'alerts.why_county', { radius: typeof o.radiusMi === 'number' && o.radiusMi > 0 ? o.radiusMi : 25 }) : null;
  const { primary, secondary } = cardActions(it, o.appUrl, lang);
  // The record's own link stays on every card as "public source", unless the primary button already is that link.
  const src = familyOf(it) === 'resident-request' ? null : br.href;
  return {
    it,
    tag: cardTag(it, lang),
    strong: it.label === 'act_now',
    area: it.areaTag ? upper(t(lang, 'alerts.area', { area: noDash(it.areaTag) }), lang) : null,
    freshness: [ago, dist].filter(Boolean).join(' · '),
    headline,
    value,
    contact,
    why,
    source: src && src !== primary.href ? src : null,
    primary,
    secondary,
    ...(it.residentAsk ? { ask: t(lang, 'req.card.label') } : {}),
  };
}

// ---- sections ------------------------------------------------------------------------------------------------------------------------

export interface GroupSection {
  group: AlertGroup;
  items: AlertV2Item[];
  full: AlertV2Item[];
  rest: AlertV2Item[];
}

export interface AlertLayout {
  /** Groups shown as cards, in order (the group of the strongest item first). */
  sections: GroupSection[];
  /** Low groups folded into the footer line. */
  folded: Array<{ group: AlertGroup; count: number }>;
  /** Pro keyword-watch matches. */
  keyword: AlertV2Item[];
  /** The order of everything, as digestOrder gives it. */
  ordered: AlertV2Item[];
}

export function alertLayout(items: readonly AlertV2Item[]): AlertLayout {
  const ordered = digestOrder(items) as AlertV2Item[];
  const keyword = ordered.filter((it) => !!it.keyword && !it.trade);
  const rest = ordered.filter((it) => !(it.keyword && !it.trade));
  const order: AlertGroup[] = [];
  const byGroup = new Map<AlertGroup, AlertV2Item[]>();
  for (const it of rest) {
    const g = alertGroupOf(it);
    if (!byGroup.has(g)) {
      byGroup.set(g, []);
      order.push(g);
    }
    byGroup.get(g)!.push(it);
  }
  const strongPresent = byGroup.has('permit') || byGroup.has('bid');
  const sections: GroupSection[] = [];
  const folded: AlertLayout['folded'] = [];
  for (const g of order) {
    const list = byGroup.get(g)!;
    if (strongPresent && LOW_GROUPS.includes(g)) {
      folded.push({ group: g, count: list.length });
      continue;
    }
    sections.push({ group: g, items: list, full: list.slice(0, MAX_FULL_CARDS_PER_GROUP), rest: list.slice(MAX_FULL_CARDS_PER_GROUP) });
  }
  return { sections, folded, keyword, ordered };
}

/** "one" or "many" key of a group's words. */
function groupWords(g: AlertGroup, n: number, lang: Lang): string {
  return t(lang, `alerts.group.${g}.${n === 1 ? 'one' : 'many'}` as DictKey);
}

/** "8 new builds near you that may need a yard", "An open bid near you, 2 days left", "14 new code violations near 78701". */
export function alertHeadline(layout: AlertLayout, o: Pick<AlertV2Options, 'homePlace' | 'trades' | 'now'>, lang: Lang): string {
  const first = layout.sections[0] ?? null;
  const place = o.homePlace ? noDash(o.homePlace) : t(lang, 'alerts.you');
  if (!first) {
    const n = layout.keyword.length;
    return n === 1 ? t(lang, 'alerts.h.keyword_one') : t(lang, 'alerts.h.keyword_many', { n });
  }
  const n = first.items.length;
  if (first.group === 'bid') {
    if (n === 1) {
      const it = first.items[0];
      const left = daysLeftText(it.expiresAt ?? (bidDue(it) ? `${bidDue(it)}T23:59:59Z` : null), o.now, lang);
      return left ? t(lang, 'alerts.h.bid_one_left', { left }) : t(lang, 'alerts.h.bid_one');
    }
    return t(lang, 'alerts.h.bid_many', { n });
  }
  if (first.group === 'permit' && first.items.every(isNewBuild)) {
    const need = (o.trades ?? []).map((tr) => NEW_BUILD_NEED[tr]).find(Boolean);
    if (need) return n === 1 ? t(lang, 'alerts.h.newbuild_one', { need: t(lang, need) }) : t(lang, 'alerts.h.newbuild_many', { n, need: t(lang, need) });
  }
  return n === 1 ? t(lang, 'alerts.h.one', { what: groupWords(first.group, 1, lang), place }) : t(lang, 'alerts.h.many', { n, what: groupWords(first.group, n, lang), place });
}

// ---- subject -------------------------------------------------------------------------------------------------------------------------

export const V2_SUBJECT_MAX = 70;

/** Cut at a whole word to `max`, with "…" only when something was cut. Never mid-word; one over-long word is cut as a last resort. */
function fit(s: string, max: number): string {
  if (s.length <= max) return s;
  const words = s.split(/\s+/);
  for (let n = words.length - 1; n >= 1; n--) {
    const head = words.slice(0, n).join(' ').replace(/[\s,;:.(-]+$/, '');
    if (head && head.length + 1 <= max) return `${head}…`;
  }
  return `${s.slice(0, max - 1)}…`;
}

function weekdayOrDay(due: string, now: Date, tz: string, lang: Lang): string {
  const ms = Date.parse(`${due}T12:00:00Z`);
  const days = Math.round((ms - Date.parse(`${localDay(now.getTime(), tz)}T12:00:00Z`)) / 86_400_000);
  if (days >= 0 && days <= 6) return new Intl.DateTimeFormat(lang === 'es' ? 'es' : 'en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(ms)).replace(/\.$/, '');
  return shortDay(due, lang) ?? due;
}

/** The top item itself: "Roofing bid due Thu: Fire Station #18 Roof Replacement", "New construction permit: 1601 W 10TH ST". */
export function alertSubject(layout: AlertLayout, o: Pick<AlertV2Options, 'now' | 'timeZone'>, lang: Lang): string {
  const top = layout.sections[0]?.items[0] ?? layout.keyword[0] ?? null;
  if (!top) return t(lang, 'email.subject.empty');
  if (alertGroupOf(top) === 'bid') {
    const title = noDash(bidTitle(top, lang));
    const due = bidDue(top);
    if (due) {
      const when = weekdayOrDay(due, o.now, o.timeZone, lang);
      const head = top.trade ? t(lang, 'alerts.subject.bid_due_trade', { trade: tradeLabel(top.trade, lang), when }) : t(lang, 'alerts.subject.bid_due', { when });
      return fit(`${head}: ${title}`, V2_SUBJECT_MAX);
    }
    return fit(t(lang, 'alerts.subject.bid_open', { title }), V2_SUBJECT_MAX);
  }
  return fit(noDash(`${digestWhat(top, lang)}: ${cardHeadline(top, lang)}`), V2_SUBJECT_MAX);
}

// ---- stage words ----------------------------------------------------------------------------------------------------------------------

/** "yesterday", "this morning", "earlier today", "Nov 28": when the member's last alert went out, on the member's clock. */
export function sinceWords(lastAlertAt: string | null | undefined, now: Date, tz: string, lang: Lang): string | null {
  const last = lastAlertAt ? Date.parse(lastAlertAt) : NaN;
  if (!Number.isFinite(last)) return null;
  const today = localDay(now.getTime(), tz);
  const then = localDay(last, tz);
  if (then === today) return t(lang, wallClock(last, tz).hour < 12 ? 'alerts.when.this_morning' : 'alerts.when.earlier_today');
  const y = new Date(`${today}T12:00:00Z`);
  y.setUTCDate(y.getUTCDate() - 1);
  if (then === y.toISOString().slice(0, 10)) return t(lang, 'alerts.when.yesterday');
  return shortDay(then, lang);
}

/** Trial day N of 30 from trial_ends_at: day 1 is the first 24 hours of the trial. Null when not trialing or the date is unreadable. */
export function trialDayOf(p: { subscription_status?: string | null; trial_ends_at?: string | null }, now: Date, trialDays: number): number | null {
  if (p.subscription_status !== 'trialing' || !p.trial_ends_at) return null;
  const end = Date.parse(p.trial_ends_at);
  if (!Number.isFinite(end) || end <= now.getTime()) return null;
  const left = Math.ceil((end - now.getTime()) / 86_400_000);
  return Math.min(trialDays, Math.max(1, trialDays - left + 1));
}

// ---- render --------------------------------------------------------------------------------------------------------------------------

const textStyle = (size: number, color: string, extra = '') => `font-family:${F.body};font-size:${size}px;line-height:1.5;color:${color};${extra}`;

function buttonCell(a: CardAction, primary: boolean): string {
  const fill = primary ? C.brand : C.surface;
  const ink = primary ? C.onBrand : C.ink;
  const edge = primary ? C.brand : C.lineStrong;
  return (
    `<td class="h-btn" style="background:${fill};border:1px solid ${edge};border-radius:10px;padding:12px 16px">` +
    `<a href="${escapeHtml(a.href)}" style="display:block;font-family:${F.body};font-size:15px;font-weight:600;line-height:18px;color:${ink};text-decoration:none">${escapeHtml(a.label)}</a></td>`
  );
}

function actionsHtml(p: CardParts): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 0 0;border-collapse:separate"><tr>` +
    buttonCell(p.primary, true) +
    (p.secondary ? `<td style="width:8px;font-size:0;line-height:0">&nbsp;</td>${buttonCell(p.secondary, false)}` : '') +
    `</tr></table>`
  );
}

function cardHtml(p: CardParts, lang: Lang): string {
  const chips =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tr><td>${chipHtml(escapeHtml(p.tag), p.strong)}</td>` +
    (p.area ? `<td style="width:6px;font-size:0">&nbsp;</td><td>${chipHtml(escapeHtml(p.area), false)}</td>` : '') +
    `</tr></table>`;
  const inner =
    chips +
    (p.freshness ? `<div class="h-meta" style="${textStyle(13, C.muted, 'margin:8px 0 0 0')}">${escapeHtml(p.freshness)}</div>` : '') +
    (p.ask ? `<div class="h-why" style="${textStyle(14, C.brand, 'margin:8px 0 0 0;font-weight:600')}">${escapeHtml(p.ask)}</div>` : '') +
    `<div class="h-head" style="font-family:${F.body};font-size:19px;line-height:1.3;font-weight:700;margin:6px 0 0 0;color:${C.ink}">${escapeHtml(p.headline)}</div>` +
    (p.value ? `<div class="h-why" style="${textStyle(14, C.ink, 'margin:6px 0 0 0')}">${escapeHtml(p.value)}</div>` : '') +
    (p.contact ? `<div class="h-why" style="${textStyle(14, C.ink, 'margin:6px 0 0 0')}">${escapeHtml(p.contact)}</div>` : '') +
    (p.why ? `<div class="h-meta" style="${textStyle(13, C.muted, 'margin:6px 0 0 0')}">${escapeHtml(p.why)}</div>` : '') +
    actionsHtml(p) +
    (p.source ? `<div class="h-meta" style="${textStyle(13, C.muted, 'margin:8px 0 0 0')}"><a class="h-link" href="${escapeHtml(p.source)}" style="${S.link}">${escapeHtml(t(lang, 'email.source_link'))}</a></div>` : '');
  return `<div role="listitem" style="margin:0 0 12px 0;padding:0">${cardTableHtml(inner)}</div>`;
}

function cardText(p: CardParts, lang: Lang): string {
  return [
    `${p.tag}${p.area ? ` [${p.area}]` : ''}`,
    ...(p.freshness ? [p.freshness] : []),
    ...(p.ask ? [p.ask] : []),
    p.headline,
    ...(p.value ? [p.value] : []),
    ...(p.contact ? [p.contact] : []),
    ...(p.why ? [p.why] : []),
    `${p.primary.label}: ${p.primary.href}`,
    ...(p.secondary ? [`${p.secondary.label}: ${p.secondary.href}`] : []),
    ...(p.source ? [`${t(lang, 'email.source_link')}: ${p.source}`] : []),
  ].join('\n');
}

/** Short place of an item for the "more" line: its block or address, else its place, else its title. */
function shortPlace(it: AlertV2Item, lang: Lang): string {
  if (alertGroupOf(it) === 'bid') return noDash(bidTitle(it, lang));
  const p = digestPlace(it, lang);
  return noDash(p.kind === 'address' || p.kind === 'block' ? tidyCaps(p.text) : p.text);
}

function moreLine(s: GroupSection, lang: Lang): { line: string; places: string } | null {
  if (s.rest.length === 0) return null;
  const places = [...new Set(s.rest.map((it) => shortPlace(it, lang)))];
  const shown = places.slice(0, MORE_PLACES);
  const extra = places.length - shown.length;
  return {
    line: t(lang, 'alerts.more', { n: s.rest.length, what: groupWords(s.group, s.rest.length, lang) }),
    places: shown.join(' · ') + (extra > 0 ? ` · ${t(lang, 'alerts.and_more', { n: extra })}` : ''),
  };
}

/** "14 code violations and 3 311 requests" in the member's language. */
function listWords(parts: Array<{ group: AlertGroup; count: number }>, lang: Lang): string {
  const w = parts.map((p) => `${p.count} ${groupWords(p.group, p.count, lang)}`);
  return w.length > 1 ? `${w.slice(0, -1).join(', ')} ${t(lang, 'life.and')} ${w[w.length - 1]}` : (w[0] ?? '');
}

const HONESTY: ReadonlyArray<{ groups: readonly AlertGroup[]; key: DictKey }> = [
  { groups: ['permit'], key: 'alerts.honesty.permit' },
  { groups: ['bid'], key: 'alerts.honesty.bid' },
  { groups: ['violation'], key: 'email.honesty.violation' },
  { groups: ['311'], key: 'email.honesty.311' },
  { groups: ['business'], key: 'email.honesty.business' },
  { groups: ['request'], key: 'email.honesty.request' },
  { groups: ['storm'], key: 'email.honesty.weather' },
];

/** The footer's honesty line: one opening sentence, one sentence per kind shown (cards, "more" lines and the folded line), the listing note. */
export function alertHonesty(layout: AlertLayout, lang: Lang): string {
  const groups = new Set<AlertGroup>([...layout.sections.map((s) => s.group), ...layout.folded.map((f) => f.group), ...layout.keyword.map(alertGroupOf)]);
  const listing = layout.ordered.some((it) => it.contact?.listing && (it.contact.listing.phone || it.contact.listing.website));
  return [
    t(lang, groups.has('request') ? 'email.honesty.opening_mixed' : 'alerts.honesty.opening'),
    ...HONESTY.filter((h) => h.groups.some((g) => groups.has(g))).map((h) => t(lang, h.key)),
    listing ? t(lang, 'email.honesty.listing') : null,
  ]
    .filter(Boolean)
    .join(' ');
}

export function renderAlertV2(o: AlertV2Options): Rendered {
  const lang: Lang = o.lang ?? 'en';
  const layout = alertLayout(o.items);
  const total = Math.max(o.totalCount ?? o.items.length, o.items.length);
  const appUrl = o.appUrl.replace(/\/$/, '');
  const settingsUrl = `${appUrl}/settings`;
  const place = o.homePlace ? noDash(o.homePlace) : null;
  const subject = alertSubject(layout, o, lang);
  const h1 = alertHeadline(layout, o, lang);
  const since = o.stage === 'later' ? sinceWords(o.lastAlertAt, o.now, o.timeZone, lang) : null;
  const eyebrow =
    o.stage === 'first'
      ? t(lang, 'alerts.eyebrow.first')
      : since
        ? upper(t(lang, total === 1 ? 'alerts.eyebrow.since_one' : 'alerts.eyebrow.since_many', { when: since, n: total }), lang)
        : upper(t(lang, total === 1 ? 'alerts.eyebrow.new_one' : 'alerts.eyebrow.new_many', { n: total }), lang);
  const howTo =
    o.stage === 'first'
      ? [t(lang, 'alerts.howto.body'), t(lang, o.batched ? 'alerts.howto.batched' : 'alerts.howto.instant'), o.recap ? t(lang, 'alerts.howto.recap') : null].filter(Boolean).join(' ')
      : null;
  const trial = typeof o.trialDay === 'number' ? t(lang, 'alerts.trial_day', { n: o.trialDay, total: o.trialDays ?? 30 }) : null;
  const opts = { appUrl: o.appUrl, now: o.now, radiusMi: o.radiusMi };

  const shownIds = new Set(o.items.map((it) => it.matchId).filter((x): x is number => typeof x === 'number'));
  const stillOpen = (o.stage === 'later' ? (o.stillOpen ?? []) : [])
    .filter((b) => {
      const due = bidDue({ dueDate: b.dueDate, expiresAt: b.expiresAt });
      return !!due && Date.parse(`${due}T23:59:59Z`) > o.now.getTime() && !(typeof b.matchId === 'number' && shownIds.has(b.matchId));
    })
    .slice(0, STILL_OPEN_MAX)
    .map((b) => ({ ...b, title: bidTitle({ kind: 'civic', subtype: 'bid', source: b.source ?? null, title: b.title, occurredAt: '' }, lang) }));
  const anyMore = layout.sections.some((s) => s.rest.length > 0) || layout.folded.length > 0;
  const nothingElse = o.stage === 'later' && since && !anyMore ? `${t(lang, 'alerts.nothing_else', { place: place ?? t(lang, 'alerts.you'), when: since })} ${t(lang, 'alerts.nothing_else_tail')}` : null;
  const folded = layout.folded.length > 0 ? t(lang, 'alerts.also_near', { list: listWords(layout.folded, lang) }) : null;
  const honesty = alertHonesty(layout, lang);

  // ---- HTML ----
  const sectionHtml = layout.sections
    .map((s) => {
      const more = moreLine(s, lang);
      return (
        s.full.map((it) => cardHtml(cardParts(it, opts, lang), lang)).join('') +
        (more
          ? `<div role="listitem" style="margin:0 0 12px 0;padding:0">${cardTableHtml(
              `<div class="h-head" style="${textStyle(15, C.ink, 'font-weight:700')}">${escapeHtml(more.line)}</div>` +
                `<div class="h-meta" style="${textStyle(13, C.muted, 'margin:4px 0 0 0')}">${escapeHtml(more.places)}</div>` +
                `<div style="margin:8px 0 0 0"><a class="h-link" href="${escapeHtml(o.appUrl)}" style="${S.link};font-size:15px;font-weight:600">${escapeHtml(t(lang, 'alerts.see_all', { n: s.items.length }))}</a></div>`,
            )}</div>`
          : '')
      );
    })
    .join('');
  const keywordHtml =
    layout.keyword.length > 0
      ? layout.keyword
          .map((it) => {
            const p = cardParts(it, opts, lang);
            return `<div role="listitem" style="margin:0 0 12px 0;padding:0">${cardTableHtml(
              `<div class="h-meta" style="${textStyle(13, C.muted)}">${escapeHtml(t(lang, 'alerts.keyword.h', { kw: noDash(it.keyword ?? '') }))}</div>` +
                `<div class="h-head" style="${textStyle(15, C.ink, 'font-weight:700;margin:4px 0 0 0')}">${escapeHtml(p.headline)}</div>` +
                `<div class="h-meta" style="${textStyle(13, C.muted, 'margin:2px 0 0 0')}">${escapeHtml([p.value, p.freshness].filter(Boolean).join(' · '))}</div>` +
                `<div style="margin:6px 0 0 0"><a class="h-link" href="${escapeHtml(p.primary.href)}" style="${S.link};font-size:14px;font-weight:600">${escapeHtml(p.primary.label)}</a></div>`,
            )}</div>`;
          })
          .join('')
      : '';
  const stillHtml = stillOpen
    .map((b) => {
      const href = safeUrl(b.sourceUrl) ?? cardLink({ matchId: b.matchId } as DigestItem, o.appUrl);
      const due = shortDay(bidDue({ dueDate: b.dueDate, expiresAt: b.expiresAt }), lang);
      return `<div role="listitem" style="margin:0 0 12px 0;padding:0">${cardTableHtml(
        `<div class="h-meta" style="${textStyle(12, C.muted)}">${escapeHtml(t(lang, 'alerts.still_open'))}</div>` +
          `<div class="h-head" style="${textStyle(15, C.ink, 'font-weight:700;margin:2px 0 0 0')}"><a class="h-link" href="${escapeHtml(href)}" style="color:${C.ink};text-decoration:none">${escapeHtml(noDash(b.title))}</a></div>` +
          (due ? `<div style="margin:6px 0 0 0">${chipHtml(escapeHtml(upper(t(lang, 'alerts.tag.due_only', { date: due }), lang)), false)}</div>` : ''),
      )}</div>`;
    })
    .join('');
  // Round 44: the bid reminder lines (lib/act/reminders.ts picks the bids; reminderLineFor below writes the words).
  const reminders = (o.reminders ?? []).map((r) => reminderLineFor(r.dueDay, noDash(bidTitle({ kind: 'civic', subtype: 'bid', source: r.source ?? null, title: r.title, occurredAt: '' }, lang)), lang));
  const remindHtml = reminders.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:0 0 14px 0;border-collapse:separate"><tr><td class="h-quote" style="background:${C.paper};border-radius:8px;padding:12px 14px;${textStyle(14, C.ink)}"><strong>${escapeHtml(t(lang, 'act.remind.h'))}</strong>${reminders.map((l) => `<div style="margin:4px 0 0 0">${escapeHtml(l)}</div>`).join('')}</td></tr></table>`
    : '';
  const p = (text: string, size: number, color: string, extra = '') => `<p class="h-meta" style="${textStyle(size, color, `margin:0 0 12px 0;${extra}`)}">${text}</p>`;
  const footerLinks = `<a class="h-link" href="${escapeHtml(settingsUrl)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'alerts.settings'))}</a> &middot; <a class="h-link" href="${escapeHtml(o.unsubscribeUrl)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'email.footer.off'))}</a>`;
  const html =
    digestDarkModeCss() +
    wrapOpen(560, lang, true) +
    `<p class="h-link" style="margin:0 0 6px 0;${S.eyebrow}">${escapeHtml(eyebrow)}</p>` +
    `<h1 class="h-h1" style="${S.h1};font-size:23px;margin:0 0 12px 0">${escapeHtml(h1)}</h1>` +
    remindHtml +
    (howTo
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:0 0 14px 0;border-collapse:separate"><tr><td class="h-quote" style="background:${C.paper};border-radius:8px;padding:12px 14px;${textStyle(14, C.ink)}"><strong>${escapeHtml(t(lang, 'alerts.howto.h'))}</strong> ${escapeHtml(howTo)}</td></tr></table>`
      : '') +
    `<div role="list" style="margin:0;padding:0">${sectionHtml}${stillHtml}</div>` +
    (keywordHtml ? `<div role="list" style="margin:0;padding:0">${keywordHtml}</div>` : '') +
    (folded ? p(`${escapeHtml(folded)} <a class="h-link" href="${escapeHtml(o.appUrl)}" style="${S.link}">${escapeHtml(t(lang, 'email.open_feed'))}</a> &middot; <a class="h-link" href="${escapeHtml(`${appUrl}/lists/door-hanger`)}" style="${S.link}">${escapeHtml(t(lang, 'email.act.hanger'))}</a>`, 14, C.ink, `border-top:1px solid ${C.line};padding-top:12px`) : '') +
    (nothingElse ? p(escapeHtml(nothingElse), 14, C.muted, `border-top:1px solid ${C.line};padding-top:12px`) : '') +
    `<p class="h-small" style="${S.small};line-height:1.6;margin:16px 0 0 0">${escapeHtml([honesty, trial].filter(Boolean).join(' '))} ${footerLinks}</p>` +
    `<p class="h-small" style="${S.small};margin:12px 0 0 0">${escapeHtml(t(lang, 'email.footer.why'))}${contactHtml(lang, true)}</p>` +
    '</div>' +
    postalFooterHtml(lang) +
    WRAP_CLOSE;

  // ---- text ----
  const blocks: string[] = [];
  for (const s of layout.sections) {
    for (const it of s.full) blocks.push(cardText(cardParts(it, opts, lang), lang));
    const more = moreLine(s, lang);
    if (more) blocks.push(`${more.line}\n${more.places}\n${t(lang, 'alerts.see_all', { n: s.items.length })}: ${o.appUrl}`);
  }
  for (const b of stillOpen) {
    const href = safeUrl(b.sourceUrl) ?? cardLink({ matchId: b.matchId } as DigestItem, o.appUrl);
    const due = shortDay(bidDue({ dueDate: b.dueDate, expiresAt: b.expiresAt }), lang);
    blocks.push(`${t(lang, 'alerts.still_open')}: ${noDash(b.title)}${due ? ` (${t(lang, 'alerts.tag.due_only', { date: due })})` : ''}\n${href}`);
  }
  for (const it of layout.keyword) {
    const cp = cardParts(it, opts, lang);
    blocks.push(`${t(lang, 'alerts.keyword.h', { kw: noDash(it.keyword ?? '') })}\n${cp.headline}\n${[cp.value, cp.freshness].filter(Boolean).join(' · ')}\n${cp.primary.label}: ${cp.primary.href}`);
  }
  if (folded) blocks.push(`${folded}\n${t(lang, 'email.open_feed')}: ${o.appUrl}\n${t(lang, 'email.act.hanger')}: ${appUrl}/lists/door-hanger`);
  if (nothingElse) blocks.push(nothingElse);
  const text =
    `${eyebrow}\n\n${h1}\n\n` +
    (reminders.length ? `${t(lang, 'act.remind.h')}\n${reminders.join('\n')}\n\n` : '') +
    (howTo ? `${t(lang, 'alerts.howto.h')} ${howTo}\n\n` : '') +
    blocks.join('\n\n') +
    `\n\n${[honesty, trial].filter(Boolean).join(' ')}\n${t(lang, 'alerts.settings')}: ${settingsUrl}\n\n` +
    `${t(lang, 'email.footer.why')}\n${t(lang, 'email.footer.off')}: ${o.unsubscribeUrl}\n${contactText(lang)}\n${postalFooterText(lang)}\n`;
  return { subject, html, text };
}

const WEEKDAY_ES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Round 44: "Due Wed: <title>" for an "I'm on it" bid (the same words as lib/act/reminders.ts reminderLine). */
export function reminderLineFor(dueDay: string, title: string, lang: Lang): string {
  const wd = new Date(`${dueDay}T00:00:00Z`).getUTCDay();
  return t(lang, 'act.remind.line', { day: (lang === 'es' ? WEEKDAY_ES : WEEKDAY_EN)[wd] ?? '', title });
}

// Exported for the tests: the tag words used in the design ("OPEN BID · DUE DEC 3").
export const __test = { bidDue, shortDay, fit, upper };
