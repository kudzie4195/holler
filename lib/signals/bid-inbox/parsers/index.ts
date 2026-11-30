import { candidateLinks, notOpenReason, saysNothingNew, type ParseContext, type RawItem } from '../extract';
import type { AlertFamily, AlertSource } from '../sources';
import { parseCivicPlus } from './civicplus';
import { parseGeneric } from './generic';
import { parseOpenGov } from './opengov';
import { parseOwnSite } from './own-site';

export type ParserId = AlertFamily | 'generic';

/** An item read from an alert. `notOpen` is why THIS item reads as an award, cancellation or result notice (it becomes an "info" row), or null. */
export type ParsedItem = RawItem & { notOpen: string | null };

export interface ParsedAlert {
  parser: ParserId;
  items: ParsedItem[];
  /** Set when the e-mail holds no bid at all and says so ("no new bids"). Never set because of words in an e-mail that does hold a bid. */
  skip: 'nothing_new' | null;
}

/** Which parser reads this e-mail: what the e-mail itself shows first (links and wording), the matched government's family second. */
export function detectFamily(ctx: Pick<ParseContext, 'subject' | 'text'>, source: AlertSource | null): ParserId {
  const links = candidateLinks(ctx.text);
  if (links.some((l) => /opengov\.com\/portal\/[^/]+\/projects\/\d+/i.test(l.url))) return 'opengov';
  if (links.some((l) => /bids?\.aspx\?(?:[^#]*&)?bidid=\d+/i.test(l.url)) || /\bnotify\s*me\b|civicplus/i.test(ctx.text.slice(0, 6000))) return 'civicplus';
  if (/\bopengov\b/i.test(ctx.text.slice(0, 3000))) return 'opengov';
  return source?.family ?? 'generic';
}

const RUN: Record<AlertFamily, (c: ParseContext) => RawItem[]> = {
  civicplus: parseCivicPlus,
  opengov: parseOpenGov,
  'own-site': parseOwnSite,
  // PlanetBids, the NYC City Record and BidSync / Public Purchase vendor mail are read like an own-site list: the links on the government's
  // own host or platform path, one item each (no real example of any has been seen).
  planetbids: parseOwnSite,
  'city-record': parseOwnSite,
  'vendor-portal': parseOwnSite,
};

function judged(items: RawItem[], ctx: ParseContext): ParsedItem[] {
  const single = items.length === 1;
  return items.map((it) => ({ ...it, notOpen: notOpenReason(it, ctx, single) }));
}

export function parseAlert(ctx: ParseContext, source: AlertSource | null): ParsedAlert {
  const family = detectFamily(ctx, source);
  if (family !== 'generic') {
    const items = RUN[family](ctx);
    if (items.length) return { parser: family, items: judged(items, ctx), skip: null };
  }
  const items = parseGeneric(ctx);
  if (items.length === 0 && saysNothingNew(ctx.text)) return { parser: family, items: [], skip: 'nothing_new' };
  return { parser: items.length ? 'generic' : family, items: judged(items, ctx), skip: null };
}
