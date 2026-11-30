import { findLinks, hostOf, isPersonalLink, type FoundLink } from './text';
import { normalizeUrl } from '../manual-bids/record';

/**
 * Reading an alert e-mail for a bid (round 37). Shared by every family parser. Pure; reads only the text it is given; never fetches a
 * link. All of it is pattern reading: nothing in an e-mail is ever treated as an instruction.
 */

export interface RawItem {
  title: string;
  url: string;
  /** "YYYY-MM-DD" or "YYYY-MM-DD HH:mm" (24 h), or ''. */
  dueDate: string;
  solicitationId: string;
  /** A buyer name the e-mail itself gives ("City of Apopka"), or ''. The caller prefers the matched government's own name. */
  agency: string;
  /** The part of the e-mail this item was read from (cut to 1,500 characters). Used to judge the item alone, never stored. */
  block?: string;
}

export interface ParseContext {
  subject: string;
  text: string;
  /** The buyer name of the matched government ("City of Marietta"), or ''. */
  agency: string;
  /** Hosts that count as the government's own (its bid page and sign-up hosts). */
  ownHosts: string[];
}

// ---- Dates -------------------------------------------------------------------------------------------------------------------------

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const p2 = (n: number) => String(n).padStart(2, '0');

function timeAfter(rest: string): string | null {
  const m = /^[\s,@-]*(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b\.?/i.exec(rest.slice(0, 40));
  if (m) {
    let h = Number(m[1]);
    const mi = Number(m[2] ?? '0');
    if (h < 1 || h > 12 || mi > 59) return null;
    if (/p/i.test(m[3]) && h < 12) h += 12;
    if (/a/i.test(m[3]) && h === 12) h = 0;
    return `${p2(h)}:${p2(mi)}`;
  }
  if (/^[\s,@-]*(?:at\s+)?noon\b/i.test(rest.slice(0, 20))) return '12:00';
  const m24 = /^[\s,@-]*(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*[ap]\.?m)/i.exec(rest.slice(0, 20));
  return m24 ? `${p2(Number(m24[1]))}:${m24[2]}` : null;
}

function valid(y: number, mo: number, d: number): boolean {
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export interface FoundDate {
  value: string;
  index: number;
  end: number;
}

/** Calendar dates written as 2026-12-10, 12/10/2026, 12/10/26, "December 10, 2026" or "10 December 2026", with a time when one follows. */
export function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const add = (index: number, len: number, y: number, mo: number, d: number) => {
    if (!valid(y, mo, d)) return;
    const end = index + len;
    const t = timeAfter(text.slice(end));
    out.push({ value: `${y}-${p2(mo)}-${p2(d)}${t ? ` ${t}` : ''}`, index, end });
  };
  for (const m of text.matchAll(/(?<![\d/-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g)) add(m.index ?? 0, m[0].length, Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of text.matchAll(/(?<![\d/.-])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g)) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    add(m.index ?? 0, m[0].length, y, Number(m[1]), Number(m[2]));
  }
  for (const m of text.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi)) {
    add(m.index ?? 0, m[0].length, Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2]));
  }
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b/gi)) {
    add(m.index ?? 0, m[0].length, Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]));
  }
  return out.sort((a, b) => a.index - b.index);
}

const DUE_LABEL_RE =
  /\b(?:bid\s+|proposal\s+|submission\s+|response\s+)?(?:clos(?:es|ing|e)(?:\s+(?:date|on))?|due(?:\s+date)?(?:\s+on)?|deadline|(?:proposals?|bids?|responses?|quotes?|submittals?|submissions?|qualifications?)\s+(?:are\s+)?(?:due|accepted\s+until)|opening(?:\s+date)?|bid\s+opening|respond\s+by|submit\s+by)\b/gi;

/** The date written after a closing or due word, or ''. "Posted" and "Published" dates are never taken. */
export function findDue(text: string): string {
  for (const m of text.matchAll(DUE_LABEL_RE)) {
    const from = (m.index ?? 0) + m[0].length;
    const window = text.slice(from, from + 90);
    const found = findDates(window)[0];
    if (found && !/[a-z]{5,}\s+[a-z]{5,}\s+[a-z]{5,}/i.test(window.slice(0, found.index))) return found.value;
  }
  return '';
}

// ---- Labels ----------------------------------------------------------------------------------------------------------------------

/** "Label: value", "Label | value", "Label - value", or "Label:" with the value on the next line. First hit wins. */
export function labelValue(block: string, labels: RegExp): string {
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = new RegExp(`^\\s*(?:${labels.source})\\s*(?:[:|]|\\s-\\s)\\s*(.*)$`, 'i').exec(lines[i]);
    if (!m) continue;
    const same = m[1].replace(/\s*\[https?:[^\]]*\]\s*/g, ' ').trim();
    if (same) return same.slice(0, 400);
    const next = (lines[i + 1] ?? '').replace(/\s*\[https?:[^\]]*\]\s*/g, ' ').trim();
    if (next && !/^\s*[A-Za-z #./]{2,30}\s*:\s*/.test(next)) return next.slice(0, 400);
  }
  return '';
}

export const TITLE_LABELS = /(?:new\s+(?:bid|solicitation|project|rfp|opportunity)|bid\s+title|project\s+title|project\s+name|solicitation\s+title|title|name|project|bid|rfp|subject)/;
export const NUMBER_LABELS = /(?:bid\s+(?:number|no\.?|#)|solicitation\s+(?:number|no\.?|#|id)|(?:rfp|rfq|rfi|itb|ifb)\s+(?:number|no\.?|#)|reference\s+(?:number|no\.?|#)|project\s+(?:number|no\.?|#|id)|number|reference)/;
export const AGENCY_LABELS = /(?:agency|buyer|organization|department|issued\s+by|owner|government|entity)/;

/** The value cut to the first run of letters, digits and joiners ("RFP 26-014", "26-014"), or ''. */
export function cleanNumber(v: string): string {
  const t = v.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const m = /^[A-Za-z0-9][A-Za-z0-9 ./#_-]{0,58}/.exec(t);
  return (m ? m[0] : '').trim().replace(/[.\s-]+$/, '');
}

// ---- Titles ----------------------------------------------------------------------------------------------------------------------

const GENERIC_LABEL_RE = /^(?:view|click|read|more|details?|see|learn|here|open|link|unsubscribe|manage|visit|go to|download|log ?in|sign ?in|update|subscribe|notify me|bid details?|view (?:bid|details?|project|posting)|view in browser)\b/i;
const PREFIX_RE = /^\s*(?:(?:re|fwd?|fw)\s*:\s*|\[(?:external|ext|caution|secure)[^\]]*\]\s*)+/i;
const LEAD_RE = /^\s*(?:(?:new|updated?|revised|amended|reminder)\s+)?(?:bid|bids|rfp|rfq|rfi|itb|ifb|solicitation|project|posting|notice|notification|opportunity)s?(?:\s+(?:posted|published|released|available|alert|notification|update|postings?))?\s*[:\-|]\s*/i;

/** A subject or label as a bid title: reply and "[External]" marks out, a leading "New Bid Posted:" out, cut at 200 characters. */
export function cleanTitle(raw: string): string {
  let t = raw.replace(/\s*\[https?:[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(PREFIX_RE, '').replace(LEAD_RE, '').trim();
  t = t.replace(/^[\s"'*#>-]+|[\s"'*]+$/g, '');
  return t.length > 200 ? `${t.slice(0, 197).trimEnd()}...` : t;
}

export const isGenericLabel = (s: string): boolean => !s || s.trim().length < 4 || GENERIC_LABEL_RE.test(s.trim());

/** "City of Marietta: Roof Replacement" or "Marietta - Roof Replacement" without the government's name in front. */
export function stripAgency(title: string, agency: string): string {
  if (!title || !agency) return title;
  const bare = agency.replace(/^(?:city|town|village|county)\s+of\s+/i, '');
  const names = [agency, bare].filter((n) => n.length >= 3).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (names.length === 0) return title;
  const re = new RegExp(`^(?:${names.join('|')})(?:\\s+(?:procurement|purchasing|bid|bids|notice|alert)s?)*\\s*[:\\-|]\\s*`, 'i');
  const out = title.replace(re, '').trim();
  return out.length >= 4 ? out : title;
}

/** A subject that only names the alert type ("Bid Postings", "Notify Me: Bids"), so it is no title. */
export function isTypeOnlySubject(subject: string): boolean {
  const t = cleanTitle(subject).toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return !t || /^(?:bid postings?|bids?|new bids?|bid notifications?|bid alert|notify me|procurement notifications?|notification|project (?:update|posted)|new project posted|rfp|rfps)$/.test(t);
}

// ---- Links ----------------------------------------------------------------------------------------------------------------------

const BORING_HOSTS = ['facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'linkedin.com', 'youtube.com', 'youtu.be', 'google.com', 'goo.gl', 'apple.com', 'w3.org', 'googleapis.com', 'gstatic.com', 'schemas.microsoft.com'];
const ASSET_RE = /\.(?:png|jpe?g|gif|svg|css|ico|webp|woff2?)(?:$|\?)/i;
const BID_WORD_RE = /bid|rfp|rfq|rfi|itb|ifb|solicit|proposal|quote|procure|project|tender|purchas|contract/i;

/** A link that can be a bid page: https or http, not personal, not an image, not a social or map link, and not just a site's front page. */
export function bidLinkCandidate(l: FoundLink): boolean {
  if (isPersonalLink(l.url) || ASSET_RE.test(l.url)) return false;
  const h = hostOf(l.url);
  if (!h || BORING_HOSTS.some((b) => h === b || h.endsWith(`.${b}`))) return false;
  try {
    const u = new URL(l.url);
    if ((u.pathname === '/' || u.pathname === '') && !u.search) return false;
  } catch {
    return false;
  }
  return true;
}

/** How likely a link is the bid's own page. */
export function linkScore(l: FoundLink, ownHosts: string[]): number {
  let s = 0;
  const h = hostOf(l.url);
  if (ownHosts.some((o) => o && (h === o || h.endsWith(`.${o}`)))) s += 3;
  if (/bids?\.aspx\?(?:[^#]*&)?bidid=\d+/i.test(l.url)) s += 6;
  if (/\/projects\/\d+/i.test(l.url)) s += 6;
  if (BID_WORD_RE.test(l.url)) s += 2;
  if (BID_WORD_RE.test(l.label)) s += 1;
  if (/list\.aspx|\/lists\b|notify|subscri|register|sign-?up|alert|notification|preferences/i.test(l.url)) s -= 8;
  if (/\.pdf(?:$|\?)/i.test(l.url)) s += 1;
  return s;
}

/** The links of the text that can be a bid page, one per bid address, best label kept. */
export function candidateLinks(text: string): FoundLink[] {
  const byKey = new Map<string, FoundLink>();
  for (const l of findLinks(text)) {
    if (!bidLinkCandidate(l)) continue;
    const k = normalizeUrl(l.url);
    const have = byKey.get(k);
    if (!have || (isGenericLabel(have.label) && !isGenericLabel(l.label))) byKey.set(k, have ? { ...l, line: have.line } : l);
  }
  return [...byKey.values()].sort((a, b) => a.line - b.line);
}

// ---- Items from links ---------------------------------------------------------------------------------------------------------------

/** The part of the text that belongs to each link: between the blank line or rule nearest the neighbour on each side. */
export function blocksFor(text: string, links: FoundLink[]): string[] {
  const lines = text.split('\n');
  const isBreak = (i: number) => lines[i].trim() === '' || /^[\s\-=_*~.]{3,}$/.test(lines[i]);
  const bounds: number[] = [-1];
  for (let k = 0; k < links.length - 1; k++) {
    const a = links[k].line;
    const b = links[k + 1].line;
    let cut = -1;
    for (let i = b - 1; i > a; i--) {
      if (isBreak(i)) {
        cut = i;
        break;
      }
    }
    bounds.push(cut >= 0 ? cut : Math.floor((a + b) / 2));
  }
  bounds.push(lines.length - 1);
  return links.map((_, k) => lines.slice(bounds[k] + 1, bounds[k + 1] + 1).join('\n'));
}

export interface ItemLabels {
  title: RegExp;
  number: RegExp;
  agency: RegExp;
}

/**
 * One item per bid link. Inside each link's block: the labelled title, else the link's own text, else the first plain line; the labelled
 * number, the labelled due date. With one link the whole e-mail is the block.
 */
export function itemsFromLinks(ctx: ParseContext, links: FoundLink[], labels: ItemLabels = { title: TITLE_LABELS, number: NUMBER_LABELS, agency: AGENCY_LABELS }): RawItem[] {
  const blocks = links.length === 1 ? [ctx.text] : blocksFor(ctx.text, links);
  const items: RawItem[] = [];
  links.forEach((l, i) => {
    const block = blocks[i];
    let title = stripAgency(cleanTitle(labelValue(block, labels.title)), ctx.agency);
    if (isGenericLabel(title)) title = '';
    if (!title && !isGenericLabel(l.label)) title = stripAgency(cleanTitle(l.label), ctx.agency);
    // One bid in the e-mail: the subject is the next best title, ahead of any line of the body (which is often the government's header).
    if (!title && links.length === 1 && !isTypeOnlySubject(ctx.subject)) title = stripAgency(cleanTitle(ctx.subject), ctx.agency);
    if (!title) {
      const plain = block
        .split('\n')
        .map((x) => x.replace(/\s*\[https?:[^\]]*\]\s*/g, ' ').trim())
        .find((x) => x.length >= 8 && x.length <= 200 && /[A-Za-z]{3}/.test(x) && !/^[A-Za-z #./]{2,30}\s*:/.test(x) && !isGenericLabel(x) && findDates(x).length === 0 && !/^https?:/i.test(x));
      if (plain) title = cleanTitle(plain);
    }
    items.push({
      title,
      url: l.url,
      dueDate: findDue(block),
      solicitationId: cleanNumber(labelValue(block, labels.number)),
      agency: cleanTitle(labelValue(block, labels.agency)).slice(0, 120),
      block: block.slice(0, 1500),
    });
  });
  return items;
}

/** Phrases that say the e-mail carries no new bid. */
const NOTHING_RE = /\bno\s+(?:new\s+|open\s+|current\s+|active\s+)?(?:bids?|solicitations?|rfps?|projects?|opportunities|postings?)\b/i;
export const saysNothingNew = (text: string): boolean => NOTHING_RE.test(text.slice(0, 4000));

/** Phrases that say a bid is no longer open for offers (an award, a cancellation, tabulated results). */
const NOT_OPEN_RE = /\b(?:notice\s+of\s+(?:intent\s+to\s+)?award|intent\s+to\s+award|awarded\s+to|award\s+(?:notice|announcement|recommendation)|bid\s+(?:tabulation|results)|results?\s+(?:are|is)\s+(?:posted|available)|has\s+been\s+(?:cancel+ed|awarded|closed|withdrawn)|(?:is|was)\s+cancel+ed|cancel+ation\s+notice|bid\s+cancel+ed)\b/i;
const STATUS_LABELS = /(?:bid\s+status|status|stage|result)/;
const CLOSED_STATUS_RE = /\b(?:award|awarded|cancel+ed|cancel+ation|closed|withdrawn|results?|tabulat)/i;

const firstLines = (text: string, n: number): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, n).map((l) => l.slice(0, 200));

/**
 * Why ONE item reads as a bid that is not open for offers (an award, a cancellation, results), or null. Judged on the item's own words:
 * its title, its "Status" line, the first two lines of its own block, and (when the e-mail holds a single bid) the subject and the first
 * three lines of the e-mail. A phrase deeper in the body ("the pre-bid meeting was cancelled", "results for earlier projects are posted")
 * says nothing about the bid itself, and one such e-mail never hides the other bids of a digest.
 */
export function notOpenReason(item: Pick<RawItem, 'title' | 'block'>, ctx: Pick<ParseContext, 'subject' | 'text'>, single: boolean): string | null {
  const own = item.block ?? '';
  const parts = [item.title, labelValue(own, STATUS_LABELS), ...firstLines(own, 2), ...(single ? [ctx.subject, ...firstLines(ctx.text, 3)] : [])];
  for (const p of parts) {
    const m = NOT_OPEN_RE.exec(p);
    if (m) return m[0].toLowerCase();
  }
  const status = labelValue(own, STATUS_LABELS);
  const c = status ? CLOSED_STATUS_RE.exec(status) : null;
  return c ? `status "${status.slice(0, 40)}"` : null;
}
