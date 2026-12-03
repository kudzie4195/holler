/**
 * Round 44 (HOLLER_ACT_ON_CARD): one next-step line and one main button per card, built only from what the card already holds. Pure: no
 * I/O. The feed page (app/app/page.tsx) builds an ActCard per item on the server, in the member's language, and passes it to the client
 * card; nothing here reads a switch.
 *
 *  - bid: "Register as a vendor with <buyer> (free), then submit the way the notice says." plus "Due in N days." when the due date is known.
 *    Main: Open the bid notice (the record's own page). Second: Add to calendar (an all-day event on the due day; a link, nothing fetched).
 *  - permit that names a business: "The builder is named. Offer your service this week, before they hire." Main: Search the builder (a web
 *    search of the name and town). Second: Copy a short message (the existing AI drafter, 3 lines the member sends themselves).
 *  - permit without a business: a neutral line. Main: Open the public permit.
 *  - code violation / 311: "Owner cited on the <block>." / "Reported to the city on the <block>." plus "Leave a door hanger this week."
 *    Main: Print hanger for this block (/app/lists/door-hanger?match=<id>). Block level only: the place is the record's own hundred-block,
 *    never an address (digestPlace prints an exact address for a building permit only).
 *  - storm report / weather alert / disaster: "Damage reported here" only when the record's own text reports damage; otherwise "A storm
 *    was reported here" or "A storm alert covers this area". Main: Storm address list when the card has one, else the storm door hanger.
 *  - people asking, resident requests and everything else: null (the existing Draft reply and Reply flows stay as they are).
 */
import { t, type Lang } from '@/lib/i18n';
import { buildLink, cleanText } from '@/lib/outreach/links';
import { namedContact } from '@/lib/outreach/plan';
import type { ContactInput } from '@/lib/contacts/types';
import { briefFamilyOf, damagePhraseOf } from '@/lib/signals/brief';
import { digestPlace, noDash, type DigestItem } from '@/lib/email/templates';
import { calendarLink, tidyCaps } from '@/lib/email/alert-v2';

export type ActKind = 'bid' | 'permit_named' | 'permit' | 'violation' | '311' | 'storm';

export interface ActLink {
  href: string;
  label: string;
  /** True for a link that leaves Holler: new tab, rel="noopener noreferrer". */
  external: boolean;
}

export interface ActCard {
  kind: ActKind;
  /** The next-step sentence. */
  line: string;
  /** Bids only: "Due in 3 days." Null when the due date is not known or has passed. */
  countdown: string | null;
  primary: ActLink | null;
  secondary: ActLink | null;
  /** permit_named only: the builder named on the permit, for "Copy a short message". */
  message: { name: string; label: string } | null;
}

/** What the plan reads from a feed item. All of it is already on the card (FeedItem) or on the record the page read for it. */
export interface ActInput {
  id: number;
  source: string;
  kind: string;
  subtype?: string | null;
  title: string;
  summary?: string | null;
  url?: string | null;
  city?: string | null;
  state?: string | null;
  place?: string | null;
  /** Bids: data.buyer, data.dueDate and expires_at of the record. */
  bidBuyer?: string | null;
  dueDate?: string | null;
  expiresAt?: string | null;
  deadline?: string | null;
  contacts?: ContactInput[] | null;
  /** Storm cards: the address list link the feed already shows. */
  listLink?: { href: string } | null;
}

const DAY_MS = 86_400_000;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);

/** The record's own page, forced to https and checked like any outside link. Null when it has none we can trust. */
function sourceLink(url: string | null | undefined, label: string): ActLink | null {
  const l = url ? buildLink({ type: 'source', url }) : null;
  return l ? { href: l.href, label, external: true } : null;
}

/** Which next step a card gets, or null for cards that keep only the three states. */
export function actKindOf(i: Pick<ActInput, 'source' | 'kind' | 'subtype' | 'title' | 'summary' | 'contacts'>): ActKind | null {
  if (i.kind === 'ask' || i.source === 'holler-request') return null;
  const fam = briefFamilyOf({ source: i.source, kind: i.kind, subtype: i.subtype, title: i.title, summary: i.summary });
  if (i.subtype === 'bid' || fam === 'city-bid' || fam === 'federal-bid' || fam === 'school-bid') return 'bid';
  if (fam === 'permit') return namedContact({ source: i.source, kind: i.kind }, i.contacts) ? 'permit_named' : 'permit';
  if (fam === 'violation') return 'violation';
  if (fam === '311') return '311';
  if (fam === 'storm-report' || fam === 'weather-alert' || fam === 'disaster') return 'storm';
  return null;
}

/** The due day of a bid (dueDate, else the published deadline, else expires_at), as YYYY-MM-DD. */
export function bidDueDay(i: Pick<ActInput, 'dueDate' | 'deadline' | 'expiresAt'>): string | null {
  for (const v of [i.dueDate, i.deadline, i.expiresAt]) if (isDay(v)) return v.slice(0, 10);
  return null;
}

/** "Due today." / "Due tomorrow." / "Due in N days." by calendar day (UTC, as the card's own due line). Null when unknown or past. */
export function dueCountdown(day: string | null, now: Date, lang: Lang): string | null {
  if (!day) return null;
  const due = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(due)) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const n = Math.round((due - today) / DAY_MS);
  if (n < 0) return null;
  if (n === 0) return t(lang, 'act.bid.due_today');
  if (n === 1) return t(lang, 'act.bid.due_tomorrow');
  return t(lang, 'act.bid.due_in', { n });
}

/** The record's hundred-block in normal case ("3500 block of McNeil Dr"), or null. Never an address: a block only. */
export function blockOf(i: Pick<ActInput, 'source' | 'kind' | 'subtype' | 'title' | 'summary' | 'place'>, lang: Lang): string | null {
  const p = digestPlace({ kind: i.kind, source: i.source, subtype: i.subtype ?? null, title: i.title, summary: i.summary ?? null, place: i.place ?? null, occurredAt: '' } as DigestItem, lang);
  return p.kind === 'block' ? noDash(tidyCaps(p.text)) : null;
}

function bidBuyerOf(i: ActInput): string | null {
  const own = cleanText(i.bidBuyer);
  if (own) return own;
  const c = (i.contacts ?? []).find((x) => x && x.role === 'buyer' && cleanText(x.name));
  return c ? cleanText(c.name) : null;
}

export function actCardFor(i: ActInput, now: Date, lang: Lang): ActCard | null {
  const kind = actKindOf(i);
  if (!kind) return null;
  const empty = { countdown: null, secondary: null, message: null };
  switch (kind) {
    case 'bid': {
      const buyer = bidBuyerOf(i);
      const line = i.source === 'sam-gov' ? t(lang, 'act.bid.line_sam') : buyer ? t(lang, 'act.bid.line', { buyer }) : t(lang, 'act.bid.line_generic');
      const day = bidDueDay(i);
      const primary = sourceLink(i.url, t(lang, 'act.btn.bid_notice'));
      const countdown = dueCountdown(day, now, lang);
      const secondary = day && countdown ? { href: calendarLink(noDash(i.title), day, primary?.href ?? null), label: t(lang, 'act.btn.calendar'), external: true } : null;
      return { kind, line, countdown, primary, secondary, message: null };
    }
    case 'permit_named': {
      const c = namedContact({ source: i.source, kind: i.kind }, i.contacts)!;
      const name = cleanText(c.name);
      const search = buildLink({ type: 'search', org: name, city: cleanText(c.city) || i.city, state: cleanText(c.state) || i.state });
      return {
        kind,
        line: t(lang, 'act.permit.named'),
        countdown: null,
        primary: search ? { href: search.href, label: t(lang, 'act.btn.search_builder'), external: true } : null,
        secondary: null,
        message: { name, label: t(lang, 'act.btn.copy_message') },
      };
    }
    case 'permit':
      return { kind, line: t(lang, 'act.permit.plain'), primary: sourceLink(i.url, t(lang, 'act.btn.public_permit')), ...empty };
    case 'violation':
    case '311': {
      const block = blockOf(i, lang);
      const key = kind === 'violation' ? (block ? 'act.violation.line' : 'act.violation.line_noblock') : block ? 'act.311.line' : 'act.311.line_noblock';
      return { kind, line: t(lang, key, { block }), primary: { href: `/app/lists/door-hanger?match=${i.id}`, label: t(lang, 'act.btn.hanger'), external: false }, ...empty };
    }
    case 'storm': {
      const fam = briefFamilyOf({ source: i.source, kind: i.kind, subtype: i.subtype, title: i.title, summary: i.summary });
      const reported = fam === 'storm-report';
      const damage = reported && !!damagePhraseOf(`${i.title ?? ''} ${i.summary ?? ''}`);
      const line = t(lang, damage ? 'act.storm.damage' : reported ? 'act.storm.report' : 'act.storm.alert');
      const primary: ActLink = i.listLink?.href
        ? { href: i.listLink.href, label: t(lang, 'act.btn.storm_list'), external: false }
        : { href: `/app/lists/door-hanger?storm=1&match=${i.id}`, label: t(lang, 'act.btn.storm_hanger'), external: false };
      return { kind, line, primary, ...empty };
    }
  }
}
