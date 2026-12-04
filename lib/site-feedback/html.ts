import { escapeHtml as e } from '@/lib/email/templates';
import { EMAIL_COLORS as C, EMAIL_FONTS as F, EMAIL_STYLE as S, emailHeader } from '@/lib/email/theme';
import { FEEDBACK_ERRORS, type FeedbackError } from './model';
import { FEEDBACK_API, FEEDBACK_PATH, FEEDBACK_PATH_ES } from './switch';
import type { FeedbackWords } from './words';

/**
 * Round 49: /feedback and /es/feedback as one complete HTML page each, rendered per request with no JavaScript and no streaming, the same
 * way the request confirm pages are (lib/email/html-page.ts). Why not a React page: on this site every page that reads the request (a time
 * token, the visitor's session) streams that part in behind Suspense, and a browser with JavaScript off never shows streamed content. Here
 * the whole form is in the first byte. The form posts to /api/site-feedback, which answers with this same page: "thank you", or the form
 * again with the answers kept, the problem named and a fresh time token. Every dynamic string is escaped.
 */
export interface FormValues {
  missing_trade?: string;
  missing_trade_other?: string;
  app_choice?: string;
  place?: string;
  message?: string;
  email?: string;
}

const control = `display:block;box-sizing:border-box;width:100%;min-height:44px;margin-top:6px;padding:8px 14px;font:inherit;font-size:16px;color:${C.ink};background:${C.surface};border:1px solid ${C.lineStrong};border-radius:8px`;
const label = `display:block;font-size:14px;font-weight:600;color:${C.ink}`;
const hint = `margin:6px 0 0 0;${S.muted}`;
const field = 'margin:0 0 20px 0';

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function feedbackFormHtml(o: { words: FeedbackWords; member: boolean; page: string; token: string; values?: FormValues; error?: FeedbackError | null }): string {
  const w = o.words;
  const v = o.values ?? {};
  const sel = (a: string, b: string | undefined) => (a === str(b) ? ' selected' : '');
  const options = w.tradeGroups
    .map((g) => {
      const opts = g.options.map((x) => `<option value="${e(x.id)}"${sel(x.id, v.missing_trade)}>${e(x.label)}</option>`).join('');
      return g.label ? `<optgroup label="${e(g.label)}">${opts}</optgroup>` : opts;
    })
    .join('');
  const radios = w.apps
    .map(
      (a) =>
        `<label style="display:flex;align-items:center;gap:12px;min-height:44px;color:${C.ink}"><input type="radio" name="app_choice" value="${e(a.id)}"${str(v.app_choice) === a.id ? ' checked' : ''} style="width:20px;height:20px">${e(a.label)}</label>`,
    )
    .join('');
  const email = o.member
    ? `<p style="${hint}">${e(w.memberNote)}</p>`
    : `<div style="${field}"><label for="fb-email" style="${label}">${e(w.email)}</label><input id="fb-email" name="email" type="email" maxlength="${w.max.email}" autocomplete="email" aria-describedby="fb-email-hint" value="${e(str(v.email))}" style="${control}"><p id="fb-email-hint" style="${hint}">${e(w.emailHint)}</p></div>`;
  const err = o.error && (FEEDBACK_ERRORS as readonly string[]).includes(o.error) ? `<p role="alert" style="margin:0 0 20px 0;padding:12px 16px;border:1px solid #B42318;border-radius:8px;color:#B42318;background:#FEF3F2;font-size:14px">${e(w.errors[o.error])}</p>` : '';
  return (
    err +
    `<form method="post" action="${FEEDBACK_API}">` +
    `<input type="hidden" name="lang" value="${e(w.lang)}"><input type="hidden" name="page" value="${e(o.page)}"><input type="hidden" name="t" value="${e(o.token)}">` +
    // Left empty by people (off screen and hidden from screen readers); a bot that fills it is thanked and nothing is stored.
    `<div aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden"><label for="fb-website">Website</label><input id="fb-website" name="website" type="text" tabindex="-1" autocomplete="off" value=""></div>` +
    `<div style="${field}"><label for="fb-trade" style="${label}">${e(w.trade)}</label><select id="fb-trade" name="missing_trade" style="${control}"><option value="">${e(w.tradeNone)}</option>${options}<option value="other"${sel('other', v.missing_trade)}>${e(w.tradeOther)}</option></select></div>` +
    `<div style="${field}"><label for="fb-other" style="${label}">${e(w.tradeOtherLabel)}</label><input id="fb-other" name="missing_trade_other" type="text" maxlength="${w.max.other}" value="${e(str(v.missing_trade_other))}" style="${control}"></div>` +
    `<fieldset style="${field};border:0;padding:0"><legend style="${label};margin-bottom:6px">${e(w.app)}</legend>${radios}</fieldset>` +
    `<div style="${field}"><label for="fb-place" style="${label}">${e(w.place)}</label><input id="fb-place" name="place" type="text" maxlength="${w.max.place}" autocomplete="postal-code" aria-describedby="fb-place-hint" value="${e(str(v.place))}" style="${control}"><p id="fb-place-hint" style="${hint}">${e(w.placeHint)}</p></div>` +
    `<div style="${field}"><label for="fb-message" style="${label}">${e(w.message)}</label><textarea id="fb-message" name="message" rows="5" maxlength="${w.max.message}" aria-describedby="fb-message-hint" style="${control}">${e(str(v.message))}</textarea><p id="fb-message-hint" style="${hint}">${e(w.messageHint)}</p></div>` +
    email +
    `<p style="${S.small};margin:0 0 20px 0">${e(w.privacy)}</p>` +
    `<button type="submit" style="min-height:48px;padding:0 24px;font:inherit;font-size:16px;font-weight:600;color:${C.onBrand};background:${C.brand};border:0;border-radius:8px;cursor:pointer">${e(w.send)}</button>` +
    `</form>`
  );
}

/** The whole page around a body. Not indexed (a form, not content); canonical and the en/es pair kept. */
export function feedbackPage(words: FeedbackWords, body: string, status = 200): Response {
  const self = words.lang === 'es' ? FEEDBACK_PATH_ES : FEEDBACK_PATH;
  const other = words.lang === 'es' ? FEEDBACK_PATH : FEEDBACK_PATH_ES;
  const otherLabel = words.lang === 'es' ? 'English' : 'Español';
  const html =
    `<!doctype html><html lang="${words.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex, follow"><title>${e(words.title)} | Holler</title>` +
    `<link rel="canonical" href="${self}"><link rel="alternate" hreflang="en" href="${FEEDBACK_PATH}"><link rel="alternate" hreflang="es" href="${FEEDBACK_PATH_ES}"><link rel="alternate" hreflang="x-default" href="${FEEDBACK_PATH}">` +
    `</head><body style="font-family:${F.body};background:${C.paper};color:${C.ink};margin:0;padding:24px 16px 48px;line-height:1.5">` +
    `<main id="main" style="max-width:560px;margin:0 auto"><a href="/" style="display:block;text-decoration:none">${emailHeader('')}</a>` +
    `<div style="background:${C.surface};border:1px solid ${C.line};border-top:0;border-radius:0 0 10px 10px;padding:24px 20px">` +
    `<h1 style="${S.h1};font-size:28px;margin:0 0 8px 0">${e(words.title)}</h1>` +
    body +
    `</div><p style="${S.small};margin:16px 4px"><a href="/" style="${S.mutedLink}">Holler</a> · <a href="${other}" hreflang="${words.lang === 'es' ? 'en' : 'es'}" lang="${words.lang === 'es' ? 'en' : 'es'}" style="${S.mutedLink}">${otherLabel}</a></p></main></body></html>`;
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'content-language': words.lang },
  });
}

export function feedbackIntroHtml(words: FeedbackWords): string {
  return `<p style="${S.muted};margin:0 0 20px 0">${e(words.intro)}</p>`;
}

export function feedbackThanksHtml(words: FeedbackWords, back: string): string {
  return `<p role="status" style="margin:0 0 16px 0;color:${C.ink}">${e(words.thanks)}</p><p><a href="${e(back)}" style="${S.link};display:inline-flex;align-items:center;min-height:44px">${e(words.back)}</a></p>`;
}
