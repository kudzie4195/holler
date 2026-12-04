import { postalFooterHtml, postalFooterText } from '../legal/email-footer';
import { t, type Lang } from '../i18n';
import { MAX_REPLIES_PER_REQUEST } from '../requests/constants';
import { cleanBusinessName, plainReply } from './request-emails';
import { contactAddress, escapeHtml, type Rendered } from './templates';
import { EMAIL_STYLE, buttonHtml, cardClose, wrapOpen, WRAP_CLOSE } from './theme';

/**
 * Round 47 (HOLLER_REQUESTS_V2 and HOLLER_REQUEST_INVITES): the request emails in English or Spanish, each with the resident's private
 * status link. Same look as lib/email/request-emails.ts (which stays as it was and is still used with the switches off). The words come
 * from lib/i18n/en-requests.ts and es-requests.ts. None of these ever contains the resident's email address.
 * Also here: the "no business found" email (the owner closes a request as no match) and the one invite email to a business.
 */

const S = EMAIL_STYLE;
const MUTED = S.muted;

function oneLine(s: string, max = 120): string {
  return s.replace(/[—–]/g, '-').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function noDash(s: string): string {
  return s.replace(/[—–]/g, '-');
}
function paragraphs(s: string): string {
  return escapeHtml(noDash(s)).replace(/\r?\n/g, '<br>');
}
function button(href: string, label: string): string {
  return buttonHtml(escapeHtml(href), escapeHtml(label));
}
function quote(html: string): string {
  return `<blockquote style="margin:16px 0;padding:12px 16px;${S.quote}">${html}</blockquote>`;
}
function h1(text: string): string {
  return `<h1 style="${S.h1};font-size:24px;margin:0 0 12px 0">${escapeHtml(text)}</h1>`;
}
function contactHtml(lang: Lang): string {
  const a = contactAddress();
  return a ? ` ${escapeHtml(t(lang, 'req.mail.contact'))}: <a href="mailto:${escapeHtml(a)}" style="${S.mutedLink}">${escapeHtml(a)}</a>.` : '';
}
function contactText(lang: Lang): string {
  const a = contactAddress();
  return a ? `\n${t(lang, 'req.mail.contact')}: ${a}\n` : '';
}
function statusHtml(lang: Lang, url: string): string {
  return `<p>${escapeHtml(t(lang, 'req.mail.status_line'))}</p>` + button(url, t(lang, 'req.mail.status_button'));
}
function statusText(lang: Lang, url: string): string {
  return `${t(lang, 'req.mail.status_line')} ${url}\n\n`;
}

function wrap(lang: Lang, body: string): string {
  return wrapOpen(560, lang) + body + cardClose() + postalFooterHtml(lang) + WRAP_CLOSE;
}

export interface RequestMailBase {
  lang: Lang;
  tradeLabel: string;
  place: string;
  /** The resident's private status page (/request/status?token=...). */
  statusUrl: string;
}

/** The reply email also goes out for an invite on a request made before HOLLER_REQUESTS_V2 (no status page): statusUrl may be null. */
type ReplyBase = Omit<RequestMailBase, 'statusUrl'> & { statusUrl: string | null };

/** Matched members when the request went live: 0 changes one line. routing: HOLLER_REQUEST_ROUTING is on (Holler looks for a business). */
export interface MatchInfo {
  matched: number | null;
  routing: boolean;
}

export function renderConfirmV2(o: RequestMailBase & { confirmUrl: string; summary: string | null; openDays: number; confirmDays: number }): Rendered {
  const L = o.lang;
  const trade = oneLine(o.tradeLabel);
  const place = oneLine(o.place);
  const shown = o.summary ?? t(L, 'req.mail.no_desc');
  const subject = t(L, 'req.mc.subject');
  const html = wrap(
    L,
    h1(t(L, 'req.mc.h')) +
      `<p>${escapeHtml(t(L, 'req.mc.p1', { trade, place }))}</p>` +
      button(o.confirmUrl, t(L, 'req.mc.button')) +
      `<p>${escapeHtml(t(L, 'req.mc.p2'))}</p>` +
      quote(`<strong>${escapeHtml(trade)} · ${escapeHtml(place)}</strong><br>${escapeHtml(noDash(shown))}`) +
      `<p>${escapeHtml(t(L, 'req.mc.p3', { days: o.openDays }))}</p>` +
      statusHtml(L, o.statusUrl) +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.mc.not_you', { days: o.confirmDays }))}${contactHtml(L)}</p>`,
  );
  const text =
    `${t(L, 'req.mc.h')}\n\n${t(L, 'req.mc.p1_text', { trade, place })}\n\n${o.confirmUrl}\n\n` +
    `${t(L, 'req.mc.p2')}\n\n${trade} · ${place}\n${noDash(shown)}\n\n${t(L, 'req.mc.p3', { days: o.openDays })}\n\n` +
    statusText(L, o.statusUrl) +
    `${t(L, 'req.mc.not_you', { days: o.confirmDays })}\n${contactText(L)}\n${postalFooterText(L)}\n`;
  return { subject, html, text };
}

/** The line that tells the resident, honestly, that no member does this near them yet (null when someone was matched or unknown). */
export function noMemberLine(lang: Lang, trade: string, m: MatchInfo): string | null {
  if (m.matched !== 0) return null;
  return t(lang, m.routing ? 'req.mail.none_routing' : 'req.mail.none', { trade: oneLine(trade) });
}

export function renderPublishedV2(o: RequestMailBase & MatchInfo & { summary: string | null; closeUrl: string; openDays: number }): Rendered {
  const L = o.lang;
  const trade = oneLine(o.tradeLabel);
  const place = oneLine(o.place);
  const shown = o.summary ?? t(L, 'req.mail.no_desc');
  const none = noMemberLine(L, trade, o);
  const p1 = t(L, none ? 'req.ml.p1_none' : 'req.ml.p1', { trade, place });
  const subject = t(L, 'req.ml.subject');
  const html = wrap(
    L,
    h1(t(L, 'req.ml.h')) +
      `<p>${escapeHtml(p1)}</p>` +
      quote(`<strong>${escapeHtml(trade)} · ${escapeHtml(place)}</strong><br>${escapeHtml(noDash(shown))}`) +
      (none ? `<p><strong>${escapeHtml(none)}</strong></p>` : '') +
      `<p>${escapeHtml(t(L, 'req.ml.p2', { n: MAX_REPLIES_PER_REQUEST, days: o.openDays }))}</p>` +
      statusHtml(L, o.statusUrl) +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.ml.p3'))}</p>` +
      `<p>${escapeHtml(t(L, 'req.ml.p4'))}</p>` +
      button(o.closeUrl, t(L, 'req.ml.button')) +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.ml.keep'))}${contactHtml(L)}</p>`,
  );
  const text =
    `${t(L, 'req.ml.h')}\n\n${p1}\n\n${trade} · ${place}\n${noDash(shown)}\n\n` +
    (none ? `${none}\n\n` : '') +
    `${t(L, 'req.ml.p2', { n: MAX_REPLIES_PER_REQUEST, days: o.openDays })}\n\n` +
    statusText(L, o.statusUrl) +
    `${t(L, 'req.ml.p3')}\n\n${t(L, 'req.ml.p4')} ${o.closeUrl}\n\n${t(L, 'req.ml.keep')}\n${contactText(L)}\n${postalFooterText(L)}\n`;
  return { subject, html, text };
}

export function renderReplyV2(
  o: ReplyBase & {
    businessName: string;
    businessPlace: string | null;
    message: string;
    closeUrl: string;
    reportAddress: string | null;
    replyRef: string;
    /** Round 47: a business the owner invited by email (not a Holler member). The email says so. */
    invited?: boolean;
  },
): Rendered {
  const L = o.lang;
  const cleaned = cleanBusinessName(o.businessName);
  const name = cleaned === 'A business' ? t(L, 'req.mr.unknown') : cleaned;
  const subject = t(L, 'req.mr.subject', { name });
  const place = o.businessPlace ? cleanBusinessName(o.businessPlace) : null;
  const from = place && place !== 'A business' ? `${name}, ${place}` : name;
  const message = plainReply(o.message);
  const trade = oneLine(o.tradeLabel);
  const where = oneLine(o.place);
  const report = o.reportAddress ? `mailto:${o.reportAddress}?subject=${encodeURIComponent(`Report reply ${o.replyRef}`)}` : null;
  const html = wrap(
    L,
    `<p style="margin:0 0 4px 0;${MUTED}">${escapeHtml(t(L, 'req.mr.request', { trade, place: where }))}</p>` +
      h1(subject) +
      quote(paragraphs(message)) +
      `<p>${escapeHtml(t(L, 'req.mr.from', { from }))}</p>` +
      (o.invited ? `<p style="${MUTED}">${escapeHtml(t(L, 'req.mr.invited'))}</p>` : '') +
      `<p>${escapeHtml(t(L, 'req.mr.answer'))}</p>` +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.mr.check'))}</p>` +
      (o.statusUrl ? statusHtml(L, o.statusUrl) : '') +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.mr.close_q'))} <a href="${escapeHtml(o.closeUrl)}" style="${S.mutedLink}">${escapeHtml(t(L, 'req.mr.close_link'))}</a>. ${escapeHtml(t(L, 'req.mr.close_after'))}` +
      (report ? ` ${escapeHtml(t(L, 'req.mr.report_q'))} <a href="${escapeHtml(report)}" style="${S.mutedLink}">${escapeHtml(t(L, 'req.mr.report_link'))}</a>.` : '') +
      `</p>`,
  );
  const text =
    `${t(L, 'req.mr.request', { trade, place: where })}\n\n${subject}\n\n${noDash(message)}\n\n${t(L, 'req.mr.from', { from })}\n\n` +
    (o.invited ? `${t(L, 'req.mr.invited')}\n\n` : '') +
    `${t(L, 'req.mr.answer')}\n\n${t(L, 'req.mr.check')}\n\n` +
    (o.statusUrl ? statusText(L, o.statusUrl) : '') +
    `${t(L, 'req.mr.close_q')} ${t(L, 'req.mr.close_link')}: ${o.closeUrl}\n` +
    (report ? `${t(L, 'req.mr.report_q')} ${t(L, 'req.mr.report_text', { address: o.reportAddress, ref: o.replyRef })}\n` : '') +
    `\n${postalFooterText(L)}\n`;
  return { subject, html, text };
}

/** The owner closed the request as "no match" (only then: the owner looked). The request is closed right after (email and description wiped). */
export function renderNoMatch(o: { lang: Lang; tradeLabel: string; place: string; requestUrl: string }): Rendered {
  const L = o.lang;
  const trade = oneLine(o.tradeLabel);
  const place = oneLine(o.place);
  const subject = t(L, 'req.mail.nomatch_subject');
  const html = wrap(
    L,
    h1(t(L, 'req.mail.nomatch_h')) +
      `<p>${escapeHtml(t(L, 'req.mail.nomatch_p1', { trade, place }))}</p>` +
      `<p>${escapeHtml(t(L, 'req.mail.nomatch_p2'))}</p>` +
      `<p>${escapeHtml(t(L, 'req.mail.nomatch_p3'))}</p>` +
      button(o.requestUrl, t(L, 'req.mail.nomatch_button')) +
      `<p style="${MUTED}">${contactHtml(L).trim()}</p>`,
  );
  const text =
    `${t(L, 'req.mail.nomatch_h')}\n\n${t(L, 'req.mail.nomatch_p1', { trade, place })}\n\n${t(L, 'req.mail.nomatch_p2')}\n\n` +
    `${t(L, 'req.mail.nomatch_p3')} ${o.requestUrl}\n${contactText(L)}\n${postalFooterText(L)}\n`;
  return { subject, html, text };
}

/**
 * Round 47 review D1-P2-2: a routed request that ran out with no reply. It says only what happened (no claim that anyone looked), and
 * the request is closed and wiped right after this is sent.
 */
export function renderRanOut(o: { lang: Lang; tradeLabel: string; place: string; openDays: number; requestUrl: string }): Rendered {
  const L = o.lang;
  const trade = oneLine(o.tradeLabel);
  const place = oneLine(o.place);
  const subject = t(L, 'req.mail.ranout_subject');
  const p1 = t(L, 'req.mail.ranout_p1', { trade, place, days: o.openDays });
  const html = wrap(
    L,
    h1(t(L, 'req.mail.ranout_h')) +
      `<p>${escapeHtml(p1)}</p>` +
      `<p>${escapeHtml(t(L, 'req.mail.ranout_p2'))}</p>` +
      `<p>${escapeHtml(t(L, 'req.mail.nomatch_p3'))}</p>` +
      button(o.requestUrl, t(L, 'req.mail.nomatch_button')) +
      `<p style="${MUTED}">${contactHtml(L).trim()}</p>`,
  );
  const text =
    `${t(L, 'req.mail.ranout_h')}\n\n${p1}\n\n${t(L, 'req.mail.ranout_p2')}\n\n` +
    `${t(L, 'req.mail.nomatch_p3')} ${o.requestUrl}\n${contactText(L)}\n${postalFooterText(L)}\n`;
  return { subject, html, text };
}

/**
 * The one email to an invited business. Trade, city, the filtered description (never the raw text, never the resident's address), a
 * single-use reply link, a join link, the opt-out link and the postal footer the other emails carry.
 */
export function renderInvite(o: { lang: Lang; tradeLabel: string; place: string; summary: string | null; replyUrl: string; joinUrl: string; optoutUrl: string }): Rendered {
  const L = o.lang;
  const trade = oneLine(o.tradeLabel);
  const place = oneLine(o.place);
  const shown = o.summary ?? t(L, 'req.mail.no_desc');
  const subject = oneLine(t(L, 'req.inv.subject', { trade, place }), 160);
  const html = wrap(
    L,
    h1(t(L, 'req.inv.h', { trade })) +
      `<p>${escapeHtml(t(L, 'req.inv.p1', { place }))}</p>` +
      quote(`<strong>${escapeHtml(trade)} · ${escapeHtml(place)}</strong><br>${escapeHtml(noDash(shown))}`) +
      `<p>${escapeHtml(t(L, 'req.inv.p2'))}</p>` +
      button(o.replyUrl, t(L, 'req.inv.button')) +
      `<p>${escapeHtml(t(L, 'req.inv.join'))} <a href="${escapeHtml(o.joinUrl)}" style="${S.mutedLink}">${escapeHtml(o.joinUrl)}</a></p>` +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.inv.once'))} ${escapeHtml(t(L, 'req.inv.why', { trade }))}</p>` +
      `<p style="${MUTED}">${escapeHtml(t(L, 'req.inv.optout'))} <a href="${escapeHtml(o.optoutUrl)}" style="${S.mutedLink}">${escapeHtml(o.optoutUrl)}</a></p>`,
  );
  const text =
    `${t(L, 'req.inv.h', { trade })}\n\n${t(L, 'req.inv.p1', { place })}\n\n${trade} · ${place}\n${noDash(shown)}\n\n` +
    `${t(L, 'req.inv.p2')}\n\n${o.replyUrl}\n\n${t(L, 'req.inv.join')} ${o.joinUrl}\n\n${t(L, 'req.inv.once')} ${t(L, 'req.inv.why', { trade })}\n\n` +
    `${t(L, 'req.inv.optout')} ${o.optoutUrl}\n\n${postalFooterText(L)}\n`;
  return { subject, html, text };
}
