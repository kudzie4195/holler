import { candidateLinks, itemsFromLinks, linkScore, type ParseContext, type RawItem } from '../extract';

/**
 * CivicPlus "Notify Me" Bid Postings e-mails (about 57 of the 75 governments). ASSUMED SHAPE: the map never saw a real one. A Bid
 * Postings alert is read as: one bid page link of the form <host>/Bids.aspx?bidID=<n> per bid, with the bid's fields written near it as
 * "Bid Title", "Bid Number" and "Closing Date" (label then value, on one line or the next). Only links that look like a bid page count;
 * the sign-up, unsubscribe and "manage your subscription" links are never one (lib/signals/bid-inbox/text.ts isPersonalLink). If no
 * bidID link is found the generic parser runs instead.
 */
export function parseCivicPlus(ctx: ParseContext): RawItem[] {
  const links = candidateLinks(ctx.text).filter((l) => /bids?\.aspx\?(?:[^#]*&)?bidid=\d+/i.test(l.url) || linkScore(l, ctx.ownHosts) >= 5);
  if (links.length === 0) return [];
  return itemsFromLinks(ctx, links);
}
