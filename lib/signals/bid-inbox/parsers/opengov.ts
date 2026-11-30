import { candidateLinks, cleanTitle, itemsFromLinks, type ParseContext, type RawItem } from '../extract';

/**
 * OpenGov Procurement "Follow" e-mails (13 of the 75 governments). ASSUMED SHAPE: the map never saw a real one. A notification is read
 * as: a project link of the form procurement.opengov.com/portal/<government>/projects/<id>, a project name in the subject (after
 * "New project:" or similar) or on a "Project" line, and a "Proposal Due" or "Due Date" line. Announcements about awards or cancelled
 * projects are not read as new bids (the caller sets those aside).
 */
export function parseOpenGov(ctx: ParseContext): RawItem[] {
  const links = candidateLinks(ctx.text).filter((l) => /opengov\.com\/portal\/[^/]+\/projects\/\d+/i.test(l.url));
  if (links.length === 0) return [];
  const items = itemsFromLinks(ctx, links);
  // The subject often reads "New project posted: <name>": with one project and no title found, that is the title.
  if (items.length === 1 && !items[0].title) {
    const m = /(?:new\s+project|project\s+(?:posted|published|released|updated)|addendum)[^:]*:\s*(.+)$/i.exec(ctx.subject);
    if (m) items[0].title = cleanTitle(m[1]);
  }
  return items;
}
