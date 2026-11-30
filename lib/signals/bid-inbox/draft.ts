import { buildManualBid, cleanUrl, contactFound, contactText, isListPage, linkHost, normalizeUrl, PROBLEM_TEXT, titleKeyOf, type ManualBidFields, type ManualBidProblem } from '../manual-bids/record';
import type { RawItem } from './extract';
import type { AlertSource } from './sources';
import { onHost } from './text';

/**
 * A parsed alert item turned into a draft and checked with the SAME rules quick add uses (lib/signals/manual-bids/record.ts
 * buildManualBid): an https link that is not a shortener, no portal whose terms ban commercial use (Bonfire, IonWave, DemandStar), a
 * served place, a title and agency that carry no phone number, e-mail address, street address or person's name, a due date that is
 * still open. Nothing is rewritten to pass: a field that looks like contact details is left empty and the draft says so.
 *
 *   parsed    every check passed: ready for the owner's Preview and Publish.
 *   partial   something is missing or needs an edit (no due date, no trade matched, a blanked field): the owner edits it, then publishes.
 *   rejected  cannot be fixed by editing: terms-banned host, link shortener, outside the served area, already closed, due date far away.
 */

export interface DraftFields {
  title: string;
  agency: string;
  dueDate: string;
  url: string;
  place: string;
  solicitationId: string;
}

export type DraftStatus = 'parsed' | 'partial' | 'rejected';

export interface EvaluatedDraft {
  fields: DraftFields;
  status: DraftStatus;
  /** The plain reason a draft is partial or rejected, or a note on a parsed one; null when there is nothing to say. */
  error: string | null;
  problem: ManualBidProblem | null;
  /** The bid's identity for "a second e-mail for the same bid": its link, plus the title unless the link carries the bid's own id. */
  dedupeKey: string | null;
}

const REJECT: ReadonlySet<ManualBidProblem> = new Set(['terms_host', 'short_link', 'outside_area', 'closed', 'due_far']);

/** A link that holds the bid's own id (Bids.aspx?bidID=412, /projects/1234): the link alone names the bid. */
function idLink(url: string): boolean {
  return /bids?\.aspx\?(?:[^#]*&)?bidid=\d+/i.test(url) || /\/projects\/\d+/i.test(url);
}

export function dedupeKeyOf(url: string, title: string): string | null {
  if (!url) return null;
  const base = normalizeUrl(url);
  if (idLink(url) && !isListPage(url)) return base;
  const t = titleKeyOf(title);
  return t ? `${base}|${t}` : base;
}

/** http becomes https only on the government's own host (a bid page that has always answered on both); any other http link stays refused. */
function upgradeHttp(url: string, ownHosts: string[]): string {
  if (!/^http:\/\//i.test(url)) return url;
  const h = linkHost(url.replace(/^http:/i, 'https:'));
  return ownHosts.some((o) => o && onHost(h, o)) ? url.replace(/^http:/i, 'https:') : url;
}

export function evaluateDraft(item: RawItem, source: AlertSource | null, opts: { ambiguous?: boolean; ambiguousNames?: string[]; now: Date }): EvaluatedDraft {
  const notes: string[] = [];
  const own = [source?.bidHost, source?.signupHost].filter((h): h is string => !!h);
  const url = cleanUrl(upgradeHttp(item.url, own)) ?? '';
  if (item.url && !url) notes.push('The link is not a plain https address.');

  const keep = (field: 'title' | 'agency' | 'solicitation number', text: string): string => {
    const kind = contactFound(text, { numberField: field === 'solicitation number' });
    if (!kind) return text;
    notes.push(`${contactText(field, kind)} It was left empty here; type it from the stored text.`);
    return '';
  };
  const title = keep('title', item.title.trim());
  const agency = source ? source.agency : keep('agency', item.agency.trim());
  const solicitationId = keep('solicitation number', item.solicitationId.trim());
  const fields: DraftFields = { title, agency, dueDate: item.dueDate, url, place: source?.seatZip ?? '', solicitationId };

  const asManual: ManualBidFields = { url, title, agency, dueDate: item.dueDate, place: fields.place, solicitationId };
  const built = buildManualBid(asManual, { now: opts.now });
  const dedupeKey = dedupeKeyOf(url, title);
  const noteText = notes.length ? notes.join(' ') : null;
  if (opts.ambiguous) {
    const also = (opts.ambiguousNames ?? []).join(' or ');
    notes.push(`Could be ${also || 'more than one government'}: check the agency before publishing.`);
  }
  if (!built.ok) {
    const reason = built.detail ?? PROBLEM_TEXT[built.problem];
    return { fields, status: REJECT.has(built.problem) ? 'rejected' : 'partial', error: [reason, ...notes].join(' '), problem: built.problem, dedupeKey };
  }
  if (opts.ambiguous) return { fields, status: 'partial', error: notes.join(' '), problem: null, dedupeKey };
  return { fields, status: 'parsed', error: noteText, problem: null, dedupeKey };
}
