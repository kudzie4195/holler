import { candidateLinks, saysNotOpen, saysNothingNew, type ParseContext, type RawItem } from '../extract';
import type { AlertFamily, AlertSource } from '../sources';
import { parseCivicPlus } from './civicplus';
import { parseGeneric } from './generic';
import { parseOpenGov } from './opengov';
import { parseOwnSite } from './own-site';

export type ParserId = AlertFamily | 'generic';

export interface ParsedAlert {
  parser: ParserId;
  items: RawItem[];
  /** Set when the e-mail is read as carrying no bid to publish. */
  skip: 'nothing_new' | 'not_open' | null;
}

/** Which parser reads this e-mail: what the e-mail itself shows first (links and wording), the matched government's family second. */
export function detectFamily(ctx: Pick<ParseContext, 'subject' | 'text'>, source: AlertSource | null): ParserId {
  const links = candidateLinks(ctx.text);
  if (links.some((l) => /opengov\.com\/portal\/[^/]+\/projects\/\d+/i.test(l.url))) return 'opengov';
  if (links.some((l) => /bids?\.aspx\?(?:[^#]*&)?bidid=\d+/i.test(l.url)) || /\bnotify\s*me\b|civicplus/i.test(ctx.text.slice(0, 6000))) return 'civicplus';
  if (/\bopengov\b/i.test(ctx.text.slice(0, 3000))) return 'opengov';
  return source?.family ?? 'generic';
}

const RUN: Record<AlertFamily, (c: ParseContext) => RawItem[]> = { civicplus: parseCivicPlus, opengov: parseOpenGov, 'own-site': parseOwnSite };

export function parseAlert(ctx: ParseContext, source: AlertSource | null): ParsedAlert {
  if (saysNotOpen(ctx.subject, ctx.text)) return { parser: detectFamily(ctx, source), items: [], skip: 'not_open' };
  const family = detectFamily(ctx, source);
  if (family !== 'generic') {
    const items = RUN[family](ctx);
    if (items.length) return { parser: family, items, skip: null };
  }
  const items = parseGeneric(ctx);
  if (items.length === 0 && saysNothingNew(ctx.text)) return { parser: family, items: [], skip: 'nothing_new' };
  return { parser: items.length ? 'generic' : family, items, skip: null };
}
