import { htmlPage } from '@/lib/email/html-page';
import { isTokenShape } from './tokens';
import { OPEN_DAYS } from './constants';
import { parseLang, t, type Lang } from '@/lib/i18n';
import type { CloseResult, ConfirmResult } from './service';

/**
 * Plain pages for the confirm and close links. Two steps, like /api/auth/verify: email scanners open every link, so GET only shows a
 * button and the POST does the work. An unknown, expired or used link always gets the same 200 page, with nothing about the request.
 */
const NOT_ACTIVE = () =>
  htmlPage('This link is not active', 'It may have expired or already been used. You can send a new request any time.', {
    links: [{ href: '/request', label: 'Ask for a service' }],
  });

export function tokenFrom(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function confirmStep(token: string): Response {
  if (!isTokenShape(token)) return NOT_ACTIVE();
  return htmlPage('Confirm your request', 'Press the button to post it. Public pages show only the service and your city. Matching businesses get your description and can reply by email.', {
    form: { action: '/request/confirm', button: 'Confirm my request', fields: { token } },
  });
}

export function confirmAnswer(result: ConfirmResult): Response {
  switch (result.state) {
    case 'confirmed':
    case 'already_open':
      return htmlPage(
        result.state === 'confirmed' ? 'Your request is live' : 'Your request is already live',
        `Matching businesses near you can reply by email for ${OPEN_DAYS} days. Holler is new, so some areas have no businesses yet. Keep the close link from your email if you change your mind.`,
        { links: [{ href: result.closeUrl, label: 'Close my request now' }] },
      );
    case 'ended':
      return htmlPage('This request is closed', 'It no longer takes replies. You can send a new request any time.', {
        links: [{ href: '/request', label: 'Ask for a service' }],
      });
    case 'invalid':
      return NOT_ACTIVE();
    default:
      return htmlPage('Something went wrong', 'We could not post your request. Try the link again in a moment.', { status: 503 });
  }
}

export function closeStep(token: string): Response {
  if (!isTokenShape(token)) return NOT_ACTIVE();
  return htmlPage(
    'Close this request?',
    'Closing stops new replies and takes it off Holler within about 15 minutes. We delete your email address and your description. This cannot be undone.',
    { form: { action: '/request/close', button: 'Close the request', fields: { token } } },
  );
}

export function closeAnswer(result: CloseResult): Response {
  switch (result.state) {
    case 'closed':
      return htmlPage('Request closed', 'It gets no more replies and leaves Holler within about 15 minutes. We deleted your email address and your description.', {
        links: [{ href: '/request', label: 'Ask for something else' }],
      });
    case 'removed':
      return htmlPage('Request removed', 'Replies are stopped, it leaves public pages within about 15 minutes, and the email address and description are deleted.');
    case 'already_closed':
      return htmlPage('Already closed', 'This request was closed before. Nothing else to do.');
    case 'invalid':
      return NOT_ACTIVE();
    default:
      return htmlPage('Something went wrong', 'We could not close the request. Try the link again in a moment.', { status: 503 });
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Round 47 (HOLLER_REQUESTS_V2): the same pages in the resident's language, with the private status link. Used only when the switch is
// on (the routes pass `v2`); the functions above stay as they were. The words are lib/i18n/en-requests.ts and es-requests.ts.
// ---------------------------------------------------------------------------------------------------------------------------------

export interface PageV2 {
  lang: Lang;
  /** The resident's status page, when the route knows it (after a confirm or a close it is worked out from the request id). */
  statusUrl?: string | null;
}

/** ?lang=es on a confirm or close link means Spanish; anything else English. */
export function langFrom(value: unknown): Lang {
  return parseLang(typeof value === 'string' ? value.trim() : value);
}

/** The path a confirm or close form posts to, carrying the language so the answer page is in it too. */
function action(path: string, lang: Lang): string {
  return lang === 'es' ? `${path}?lang=es` : path;
}
function requestHome(lang: Lang): string {
  return lang === 'es' ? '/es/request' : '/request';
}

const notActiveV2 = (L: Lang) =>
  htmlPage(t(L, 'req.link.inactive_t'), t(L, 'req.link.inactive_p'), { lang: L, links: [{ href: requestHome(L), label: t(L, 'req.link.ask') }] });

function statusLink(v: PageV2): { href: string; label: string }[] {
  return v.statusUrl ? [{ href: v.statusUrl, label: t(v.lang, 'req.link.status') }] : [];
}

export function confirmStepV2(token: string, v: PageV2): Response {
  const L = v.lang;
  if (!isTokenShape(token)) return notActiveV2(L);
  return htmlPage(t(L, 'req.link.confirm_t'), t(L, 'req.link.confirm_p'), {
    lang: L,
    form: { action: action('/request/confirm', L), button: t(L, 'req.link.confirm_b'), fields: { token } },
  });
}

export function confirmAnswerV2(result: ConfirmResult, v: PageV2): Response {
  const L = v.lang;
  switch (result.state) {
    case 'confirmed':
    case 'already_open':
      return htmlPage(t(L, result.state === 'confirmed' ? 'req.link.live_t' : 'req.link.already_t'), t(L, 'req.link.live_p', { days: OPEN_DAYS }), {
        lang: L,
        links: [...statusLink(v), { href: result.closeUrl, label: t(L, 'req.link.close_now') }],
      });
    case 'ended':
      return htmlPage(t(L, 'req.link.ended_t'), t(L, 'req.link.ended_p'), { lang: L, links: [{ href: requestHome(L), label: t(L, 'req.link.ask') }] });
    case 'invalid':
      return notActiveV2(L);
    default:
      return htmlPage(t(L, 'req.link.error_t'), t(L, 'req.link.confirm_err'), { lang: L, status: 503 });
  }
}

export function closeStepV2(token: string, v: PageV2): Response {
  const L = v.lang;
  if (!isTokenShape(token)) return notActiveV2(L);
  return htmlPage(t(L, 'req.link.close_t'), t(L, 'req.link.close_p'), {
    lang: L,
    form: { action: action('/request/close', L), button: t(L, 'req.link.close_b'), fields: { token } },
  });
}

export function closeAnswerV2(result: CloseResult, v: PageV2): Response {
  const L = v.lang;
  switch (result.state) {
    case 'closed':
      return htmlPage(t(L, 'req.link.closed_t'), t(L, 'req.link.closed_p'), { lang: L, links: [...statusLink(v), { href: requestHome(L), label: t(L, 'req.link.ask_other') }] });
    case 'removed':
      return htmlPage(t(L, 'req.link.removed_t'), t(L, 'req.link.removed_p'), { lang: L, links: statusLink(v) });
    case 'already_closed':
      return htmlPage(t(L, 'req.link.already_closed_t'), t(L, 'req.link.already_closed_p'), { lang: L, links: statusLink(v) });
    case 'invalid':
      return notActiveV2(L);
    default:
      return htmlPage(t(L, 'req.link.error_t'), t(L, 'req.link.close_err'), { lang: L, status: 503 });
  }
}
