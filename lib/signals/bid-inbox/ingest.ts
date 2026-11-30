import { createHash } from 'node:crypto';
import type { AuthResult } from './auth';
import { evaluateDraft } from './draft';
import { candidateLinks, type ParseContext } from './extract';
import { MAX_ITEMS_PER_EMAIL, MAX_RAW_TEXT } from './flag';
import { matchSource } from './match';
import { parseAlert } from './parsers';
import { findDedupe, insertRows, rowsForEmail, type InboxRowInput, type MatchStatus } from './store';
import { clip, findLinks, htmlToText, oneLineText, senderDomain, stripControl, storedText, tidy } from './text';
import type { Db } from '@/lib/signals/store';

/**
 * One inbound alert e-mail into holler_bid_inbox rows (round 37). The e-mail is UNTRUSTED text: it is read for a title, a link and a
 * date, stored cut short with e-mail addresses, phone numbers and sign-in links removed, and never acted on. Nothing here fetches a link,
 * sends mail, publishes a bid or calls a model. Every e-mail leaves at least one row: a draft, a duplicate, a rejected note, or
 * "unparsed" with its text. Only the sender's DOMAIN is kept (never a name or an address).
 */

export interface InboundEmail {
  /** The provider's message id (Resend email id) or a hash of the content: one e-mail, one key, so a re-delivered webhook adds nothing. */
  emailKey: string;
  /** The From header as received. Only its domain is kept. */
  from: string | null;
  subject: string;
  text: string;
  html: string | null;
  to: string[];
  /** SPF / DKIM / DMARC of the e-mail (lib/signals/bid-inbox/auth.ts). Missing means unknown, and an unknown sender is never "ready". */
  auth?: AuthResult;
  /** Set when the body could not be fetched from the provider: the e-mail is stored as unparsed with this reason and retried on redelivery. */
  bodyError?: string | null;
}

export type IngestOutcome =
  | { kind: 'already'; rows: number }
  | { kind: 'stored'; rows: number; drafts: number; duplicates: number; rejected: number; unparsed: number; matched: MatchStatus; government: string | null; info?: number; refusedByDb?: boolean };

/** The reason stored with an e-mail whose body could not be fetched; the next delivery of the same e-mail replaces it. */
export const BODY_FAILED = 'body not fetched from the provider';

export interface IngestDeps {
  db: Pick<Db, 'from'>;
  now: Date;
  /** The configured inbox address (lower-case), or null for no recipient check. */
  address: string | null;
}

/** A key for a forwarded e-mail that carries no message id: a hash of what identifies it. */
export function contentKey(parts: { from: string | null; subject: string; text: string; to: string[] }): string {
  const h = createHash('sha256').update(`${parts.from ?? ''}\u0000${parts.subject}\u0000${parts.to.join(',')}\u0000${parts.text.slice(0, 20_000)}`).digest('hex');
  return `h:${h.slice(0, 40)}`;
}

/** Cut BEFORE any other processing, so no pattern ever meets more than this much of an e-mail. */
export const MAX_PLAIN_CHARS = 200_000;
export const MAX_HTML_CHARS = 600_000;
const MAX_SUBJECT_CHARS = 1000;

/** The readable body: the HTML part as text (it keeps each link's own words), or the plain part, whichever shows more bid links. */
export function bodyText(email: Pick<InboundEmail, 'text' | 'html'>): string {
  const plain = tidy(stripControl(String(email.text ?? '').slice(0, MAX_PLAIN_CHARS)));
  const fromHtml = email.html ? htmlToText(String(email.html).slice(0, MAX_HTML_CHARS)) : '';
  if (!fromHtml) return plain;
  if (!plain) return fromHtml;
  return candidateLinks(fromHtml).length >= candidateLinks(plain).length ? fromHtml : plain;
}

/** The bare addresses of a To list: "Bids <bids@x.com>", "a@x.com, b@x.com" and "bids@x.com" each give their address, lower-case. */
export function addressesOf(list: string[]): string[] {
  const out: string[] = [];
  for (const entry of list.slice(0, 40)) {
    for (const part of String(entry).slice(0, 640).split(/[,;]/)) {
      const m = /<([^<>]{1,320})>/.exec(part);
      const a = (m ? m[1] : part).trim().toLowerCase();
      if (a) out.push(a);
    }
  }
  return out;
}

/** An exact match: "evilbids@in.localholler.com" is not "bids@in.localholler.com". */
function addressedHere(email: InboundEmail, address: string): boolean {
  return addressesOf(email.to).some((a) => a === address.toLowerCase());
}

export async function ingestEmail(deps: IngestDeps, email: InboundEmail, attempt = 0): Promise<IngestOutcome> {
  const existing = await rowsForEmail(deps.db, email.emailKey);
  const retry = existing.length > 0 && existing.every((r) => r.parse_status === 'unparsed' && (r.error ?? '').startsWith(BODY_FAILED));
  if (existing.length > 0 && !retry) return { kind: 'already', rows: existing.length };
  if (retry && email.bodyError) return { kind: 'already', rows: existing.length };
  // A retry of an e-mail stored without its body REPLACES the placeholder in the same statement that adds the real rows (an upsert on
  // email_key and item_index): the placeholder is never deleted first, so a failure in between loses nothing.
  const replace = retry;

  const fromDomain = senderDomain(email.from);
  const subject = oneLineText(clip(email.subject ?? '', MAX_SUBJECT_CHARS), 300);
  const auth: AuthResult = email.auth ?? 'unknown';
  const base = { email_key: email.emailKey, from_address: fromDomain, subject, auth_result: auth, duplicate_of: null as number | null };
  const empty = { draft_title: null, draft_agency: null, draft_due: null, draft_url: null, draft_place: null, draft_solicitation: null, dedupe_key: null };
  let rawForFallback: string | null = null;
  const finish = async (rows: InboxRowInput[], summary: Omit<Extract<IngestOutcome, { kind: 'stored' }>, 'kind' | 'rows'>): Promise<IngestOutcome> => {
    const res = await insertRows(deps.db, rows, { replace });
    if (res.ok) return { kind: 'stored', rows: rows.length, ...summary };
    if (res.conflict === 'email') return { kind: 'already', rows: rows.length };
    if (res.conflict === 'data') {
      // The database refused the data itself. The e-mail is never lost for that: a minimal row keeps its text (cut to the limit), and the
      // second try drops every field but the text and the reason.
      const reason = `The database refused the rows read from this e-mail (${res.code}: ${res.message}). Only its text is kept: read it below.`;
      const keepText = rawForFallback;
      const minimal: InboxRowInput = { ...base, item_index: 0, raw_text: keepText, matched_source: null, matched_government: null, match_status: 'unmatched', family: null, parse_status: 'rejected_by_db', ...empty, error: reason };
      const bare: InboxRowInput = { ...minimal, from_address: null, subject: null, auth_result: 'unknown' };
      for (const row of [minimal, bare]) {
        const r2 = await insertRows(deps.db, [row], { replace });
        if (r2.ok) return { kind: 'stored', rows: 1, drafts: 0, duplicates: 0, rejected: 0, unparsed: 1, matched: 'unmatched', government: null, refusedByDb: true };
        if (r2.conflict === 'email') return { kind: 'already', rows: 1 };
        if (r2.conflict !== 'data') break;
      }
      throw new Error('bid inbox insert refused');
    }
    if (attempt >= 2) throw new Error('bid inbox insert conflict');
    return ingestEmail(deps, email, attempt + 1);
  };

  if (email.bodyError) {
    const row: InboxRowInput = { ...base, item_index: 0, raw_text: null, matched_source: null, matched_government: null, match_status: 'unmatched', family: null, parse_status: 'unparsed', ...empty, error: `${BODY_FAILED}: ${email.bodyError}`.slice(0, 300) };
    return finish([row], { drafts: 0, duplicates: 0, rejected: 0, unparsed: 1, matched: 'unmatched', government: null });
  }

  if (deps.address && !addressedHere(email, deps.address)) {
    const row: InboxRowInput = { ...base, item_index: 0, raw_text: null, matched_source: null, matched_government: null, match_status: 'unmatched', family: null, parse_status: 'rejected', ...empty, error: 'Sent to another address on the receiving domain, not to the bid inbox address.' };
    return finish([row], { drafts: 0, duplicates: 0, rejected: 1, unparsed: 0, matched: 'unmatched', government: null });
  }

  const text = bodyText(email);
  const links = findLinks(text);
  const match = matchSource({ fromDomain, subject: clip(email.subject ?? '', MAX_SUBJECT_CHARS), text, links });
  const source = match.status === 'unmatched' ? null : match.source;
  const hint = match.status === 'unmatched' ? match.hint : null;
  const ownHosts = source ? [source.bidHost, source.signupHost].filter((h): h is string => !!h) : [];
  const ctx: ParseContext = { subject: clip(email.subject ?? '', 300), text, agency: source?.agency ?? '', ownHosts };
  const parsed = parseAlert(ctx, source);
  const common = {
    ...base,
    matched_source: source?.id ?? null,
    matched_government: source ? `${source.government}, ${source.state}` : null,
    match_status: match.status as MatchStatus,
    family: parsed.parser,
  };
  const raw = storedText(text, MAX_RAW_TEXT);
  rawForFallback = raw || null;

  if (parsed.items.length === 0) {
    const nothing = parsed.skip !== null;
    const row: InboxRowInput = {
      ...common,
      item_index: 0,
      raw_text: raw || null,
      parse_status: nothing ? 'info' : 'unparsed',
      ...empty,
      error: nothing ? 'The e-mail says there are no new bids.' : 'No bid link or closing date could be read. The stored text is all there is.',
    };
    return finish([row], { drafts: 0, duplicates: 0, rejected: 0, unparsed: nothing ? 0 : 1, info: nothing ? 1 : 0, matched: match.status, government: row.matched_government });
  }

  const items = parsed.items.slice(0, MAX_ITEMS_PER_EMAIL);
  const overflow = parsed.items.length - items.length;
  const ambiguousNames = match.status === 'ambiguous' ? match.candidates.map((c) => c.government) : [];
  const evaluated = items.map((it) => evaluateDraft(it, source, { ambiguous: match.status === 'ambiguous', ambiguousNames, now: deps.now, auth, hint }));
  const earlier = await findDedupe(deps.db, evaluated.map((e) => e.dedupeKey).filter((k): k is string => !!k));
  const seen = new Set<string>();
  const rows: InboxRowInput[] = evaluated.map((e, i) => {
    const key = e.dedupeKey;
    const dupOf = key ? (earlier.get(key) ?? null) : null;
    const inBatch = !!key && seen.has(key);
    if (key) seen.add(key);
    const isDup = dupOf !== null || inBatch;
    const note = i === 0 && overflow > 0 ? `${overflow} more bid${overflow === 1 ? '' : 's'} in this e-mail were not read: see the stored text.` : null;
    return {
      ...common,
      item_index: i,
      raw_text: i === 0 ? raw || null : null,
      parse_status: e.status === 'info' ? 'info' : isDup ? 'duplicate' : e.status,
      draft_title: e.fields.title || null,
      draft_agency: e.fields.agency || null,
      draft_due: e.fields.dueDate || null,
      draft_url: e.fields.url || null,
      draft_place: e.fields.place || null,
      draft_solicitation: e.fields.solicitationId || null,
      dedupe_key: key,
      duplicate_of: dupOf,
      error: isDup ? 'Same bid link as an earlier e-mail.' : [e.error, note].filter(Boolean).join(' ') || null,
    };
  });
  const count = (s: InboxRowInput['parse_status']) => rows.filter((r) => r.parse_status === s).length;
  return finish(rows, { drafts: count('parsed') + count('partial'), duplicates: count('duplicate'), rejected: count('rejected'), info: count('info'), unparsed: 0, matched: match.status, government: common.matched_government });
}
