import { buildManualBid, cleanUrl, contactFound, contactText, isListPage, linkHost, normalizeUrl, PROBLEM_TEXT, titleKeyOf, type ManualBidFields, type ManualBidProblem } from '../manual-bids/record';
import type { AuthResult } from './auth';
import type { RawItem } from './extract';
import { linkTrust, type AlertSource } from './sources';
import { hostOf, onHost } from './text';

/**
 * A parsed alert item turned into a draft and checked with the SAME rules quick add uses (lib/signals/manual-bids/record.ts
 * buildManualBid): an https link that is not a shortener, no portal whose terms ban commercial use (Bonfire, IonWave, DemandStar), a
 * served place, a title and agency that carry no phone number, e-mail address, street address or person's name, a due date that is
 * still open. Nothing is rewritten to pass: a field that looks like contact details is left empty and the draft says so.
 *
 *   parsed    READY: every check passed AND the sender passed its mail checks (SPF, DKIM, DMARC) AND the e-mail is tied to one government AND
 *             the bid link is on that government's own site or its bid platform path. Anything less is "partial".
 *   partial   NEEDS CHECK: something is missing or needs an edit (no due date, no trade matched, a blanked field) or the e-mail is not proven
 *             to come from the government it names; the reason is written on the draft and shown on the owner page. The owner can still edit
 *             and publish it: only a person ever does.
 *   rejected  cannot be fixed by editing: terms-banned host, link shortener, outside the served area, already closed, due date far away.
 *   info      this item reads as an award, a cancellation or a result notice (judged on the item's own words, never on the whole e-mail):
 *             shown to the owner with the reason, never a draft.
 */

export interface DraftFields {
  title: string;
  agency: string;
  dueDate: string;
  url: string;
  place: string;
  solicitationId: string;
}

export type DraftStatus = 'parsed' | 'partial' | 'rejected' | 'info';

/** The longest link the inbox table can hold (holler_bid_inbox_draft_len). */
export const MAX_DRAFT_URL = 600;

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

export interface DraftOptions {
  ambiguous?: boolean;
  ambiguousNames?: string[];
  now: Date;
  /** SPF / DKIM / DMARC of the e-mail (lib/signals/bid-inbox/auth.ts). Default "unknown": not verified. */
  auth?: AuthResult;
  /** The government the subject or body only NAMES (a name alone never matches), for the reason text. */
  hint?: AlertSource | null;
}

export function evaluateDraft(item: RawItem & { notOpen?: string | null }, source: AlertSource | null, opts: DraftOptions): EvaluatedDraft {
  const notes: string[] = [];
  const own = [source?.bidHost, source?.signupHost].filter((h): h is string => !!h);
  let url = cleanUrl(upgradeHttp(item.url, own)) ?? '';
  if (item.url && !url) notes.push('The link is not a plain https address.');
  if (url.length > MAX_DRAFT_URL) {
    // Percent-encoding can make a long link several times longer: the inbox table holds 600 characters, and a cut link is a wrong link.
    notes.push(`The link is ${url.length} characters long, more than the inbox keeps. Copy it from the stored text.`);
    url = '';
  }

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

  if (item.notOpen) {
    return { fields, status: 'info', error: `Reads as an award, cancellation or result notice ("${item.notOpen}"). Not a new bid; nothing to publish.`, problem: null, dedupeKey: null };
  }

  const asManual: ManualBidFields = { url, title, agency, dueDate: item.dueDate, place: fields.place, solicitationId };
  const built = buildManualBid(asManual, { now: opts.now });
  const dedupeKey = dedupeKeyOf(url, title);
  const noteText = notes.length ? notes.join(' ') : null;

  // Why this is "needs check" even when every quick-add rule passes: it is not proven to come from the government it names.
  const checks: string[] = [];
  if (!source) {
    checks.push(opts.hint ? `Nothing but the subject or text ties this e-mail to ${opts.hint.government}, ${opts.hint.state} (a name alone never matches): check the sender and the link.` : 'No known government matched this e-mail: check the sender and the link.');
  } else if (url && linkTrust(source, url) === 'other') {
    checks.push(`The bid link is on ${hostOf(url) || 'another host'}, not on ${source.government}'s own site or bid platform.`);
  }
  if ((opts.auth ?? 'unknown') === 'fail') checks.push('The sender failed its mail checks (SPF, DKIM or DMARC): it may be forged.');
  else if ((opts.auth ?? 'unknown') === 'unknown') checks.push('The sender is not verified (no SPF, DKIM or DMARC result was available).');
  if (opts.ambiguous) checks.push(`Could be ${(opts.ambiguousNames ?? []).join(' or ') || 'more than one government'}: check the agency before publishing.`);

  if (!built.ok) {
    const reason = built.detail ?? PROBLEM_TEXT[built.problem];
    return { fields, status: REJECT.has(built.problem) ? 'rejected' : 'partial', error: [reason, ...notes, ...checks].join(' '), problem: built.problem, dedupeKey };
  }
  if (checks.length) return { fields, status: 'partial', error: [...notes, ...checks].join(' '), problem: null, dedupeKey };
  return { fields, status: 'parsed', error: noteText, problem: null, dedupeKey };
}
