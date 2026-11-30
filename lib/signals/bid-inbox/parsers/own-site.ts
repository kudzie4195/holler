import { candidateLinks, itemsFromLinks, linkScore, type ParseContext, type RawItem } from '../extract';

/**
 * Own-site city lists: Chicago (Procurement Services alerts), DuPage County, Boston (and Boston Public Schools) and Orlando
 * (procurement notifications). ASSUMED SHAPE: the map never saw a real one, and each site writes its own. This parser reads them the
 * only way that does not depend on the site: the links that sit on the government's own host (or on its OpenGov portal) and look like a
 * bid or notice page, one item each, with the nearest title and closing date. The government's front page and its sign-up page are not
 * bid links. With no such link the generic parser runs.
 */
export function parseOwnSite(ctx: ParseContext): RawItem[] {
  const links = candidateLinks(ctx.text)
    .map((l) => ({ l, s: linkScore(l, ctx.ownHosts) }))
    .filter((x) => x.s >= 3)
    .sort((a, b) => b.s - a.s)
    .slice(0, 10)
    .map((x) => x.l)
    .sort((a, b) => a.line - b.line);
  if (links.length === 0) return [];
  return itemsFromLinks(ctx, links);
}
