import { candidateLinks, cleanTitle, findDue, isTypeOnlySubject, linkScore, type ParseContext, type RawItem } from '../extract';

/**
 * The fallback for any alert no family parser read: the best bid-looking link, the subject as the title, the first date written after a
 * closing or due word. One item at most. It pulls links and dates and guesses nothing else: with no link and no date the e-mail is
 * "unparsed" and the owner reads the stored text.
 */
export function parseGeneric(ctx: ParseContext): RawItem[] {
  const links = candidateLinks(ctx.text)
    .map((l) => ({ l, s: linkScore(l, ctx.ownHosts) }))
    .sort((a, b) => b.s - a.s || a.l.line - b.l.line);
  const best = links[0]?.l;
  const dueDate = findDue(ctx.text);
  if (!best && !dueDate) return [];
  let title = isTypeOnlySubject(ctx.subject) ? '' : cleanTitle(ctx.subject);
  if (!title && best && best.label && best.label.length >= 8) title = cleanTitle(best.label);
  return [{ title, url: best?.url ?? '', dueDate, solicitationId: '', agency: '', block: ctx.text.slice(0, 1500) }];
}
