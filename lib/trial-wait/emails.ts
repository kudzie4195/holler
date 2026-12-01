import { escapeHtml, contactAddress, type Rendered } from '@/lib/email/templates';
import { EMAIL_STYLE, buttonHtml, cardClose, wrapOpen, WRAP_CLOSE } from '@/lib/email/theme';
import { postalFooterHtml, postalFooterText } from '@/lib/legal/email-footer';
import { TRIAL_DAYS } from '@/lib/auth/membership';
import { localizeDate, t, type Lang } from '@/lib/i18n';
import { countSentence, type WaitCounts } from './counts';

/**
 * Round 38: the two emails of the waiting trial, English and Spanish from the same code (the dictionary's tw.mail.* keys).
 *   1. renderWaitingWelcome: "Not live near you yet". Sent once, after the address is confirmed. The real counts, the trial starts the day the
 *      area goes live, and a link that stops these two emails.
 *   2. renderAreaLive: "Your area is live, your free trial starts today". Sent once, the day the trial starts.
 * Pure: every number and name is passed in. Plain words, no pressure, nothing the data does not back; no em dash anywhere.
 */
const S = EMAIL_STYLE;
const P = 'margin:0 0 12px 0';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The house rule: no em or en dash in anything we print, including a business name someone typed. */
const plain = (s: string): string => s.replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
const para = (s: string): string => `<p style="${P}">${escapeHtml(s)}</p>`;

/** "Dec 31, 2026" in UTC (Spanish: "31 dic 2026"). */
export function longDate(iso: string, lang: Lang): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return localizeDate(`${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`, lang) ?? '';
}

interface Common {
  lang: Lang;
  businessName: string;
  /** "City, ST". */
  place: string;
  /** The trade's name in the member's language, lower case where the language wants it. */
  trade: string;
  /** Where the button goes. */
  buttonUrl: string;
  unsubscribeUrl: string;
}

function shell(c: Common, subject: string, body: string, bodyText: string, button: string): Rendered {
  const { lang } = c;
  const a = contactAddress();
  const eyebrow = t(lang, 'email.eyebrow', { name: plain(c.businessName) });
  const html =
    wrapOpen(560, lang) +
    `<h1 style="${S.h1};font-size:24px;margin:0 0 16px 0"><small style="display:block;margin:0 0 6px 0;${S.eyebrow};font-weight:400;line-height:1.5">${escapeHtml(eyebrow)}</small>${escapeHtml(subject)}</h1>` +
    body +
    buttonHtml(escapeHtml(c.buttonUrl), escapeHtml(button)) +
    `<p style="${S.small};margin-top:32px">${escapeHtml(t(lang, 'tw.mail.footer'))} ` +
    `<a href="${escapeHtml(c.unsubscribeUrl)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'life.stop'))}</a>.` +
    (a ? ` ${escapeHtml(t(lang, 'email.questions'))} <a href="mailto:${escapeHtml(a)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'email.contact_us'))}</a>.` : '') +
    `</p>` +
    cardClose() +
    postalFooterHtml(lang) +
    WRAP_CLOSE;
  const text =
    `${eyebrow}: ${subject}\n\n${bodyText}\n${button}: ${c.buttonUrl}\n\n` +
    `${t(lang, 'tw.mail.footer')}\n${t(lang, 'life.stop')}: ${c.unsubscribeUrl}\n` +
    (a ? `${t(lang, 'email.questions')} ${t(lang, 'email.contact_us')}: ${a}\n` : '') +
    `\n${postalFooterText(lang)}\n`;
  return { subject, html, text };
}

export interface WaitingWelcomeInput extends Common {
  /** The real counts for the last 30 days, or null when they could not be read (then no count sentence is printed). */
  counts: WaitCounts | null;
}

export function renderWaitingWelcome(o: WaitingWelcomeInput): Rendered {
  const { lang } = o;
  const first = t(lang, 'tw.mail.w.first', { trade: o.trade, place: o.place });
  const near = o.counts ? countSentence(o.counts, lang, o.place) : '';
  const starts = t(lang, 'tw.mail.w.starts', { days: TRIAL_DAYS });
  const change = t(lang, 'tw.mail.w.change');
  const parts = [first, near, starts, change].filter(Boolean);
  return shell(o, t(lang, 'tw.mail.w.subject'), parts.map(para).join(''), `${parts.join('\n\n')}\n`, t(lang, 'tw.mail.w.cta'));
}

export interface AreaLiveInput extends Common {
  /** The moment the trial started and the end it was given (ISO). */
  startedAt: string;
  endsAt: string;
}

export function renderAreaLive(o: AreaLiveInput): Rendered {
  const { lang } = o;
  const first = t(lang, 'tw.mail.l.first', { trade: o.trade, place: o.place, days: TRIAL_DAYS, end: longDate(o.endsAt, lang) });
  const what = t(lang, 'tw.mail.l.what', { place: o.place });
  const noCard = t(lang, 'tw.mail.l.no_card');
  const parts = [first, what, noCard];
  return shell(o, t(lang, 'tw.mail.l.subject'), parts.map(para).join(''), `${parts.join('\n\n')}\n`, t(lang, 'email.open_feed'));
}
