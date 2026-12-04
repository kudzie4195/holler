import 'server-only';
import { connection } from 'next/server';
import { getProfile, getUser } from '@/lib/auth/session';
import { siteUrl } from '@/lib/env';
import type { Lang } from '@/lib/i18n';
import { feedbackFormHtml, feedbackIntroHtml, feedbackPage, feedbackThanksHtml, type FormValues } from './html';
import { cleanPath, type FeedbackError } from './model';
import { FEEDBACK_PATH, FEEDBACK_PATH_ES, feedbackWidgetEnabled } from './switch';
import { issueFormToken } from './token';
import { feedbackWords } from './words';

/**
 * Round 49: the server side of the no-JavaScript form pages (GET /feedback, GET /es/feedback) and of the form post's answer
 * (POST /api/site-feedback with a form body). Off (HOLLER_FEEDBACK_WIDGET): 404, as an unknown path.
 */

/** A member (signed in with a Holler profile) gets no email field: the answer is linked to the account. Never throws. */
export async function signedInMember(): Promise<{ id: string } | null> {
  try {
    const user = await getUser();
    return user && (await getProfile(user.id)) ? { id: user.id } : null;
  } catch {
    return null;
  }
}

/** The page the visitor came from: the Referer's path when it is this site, else the feedback page itself. */
export function fromPath(req: Request, self: string): string {
  try {
    const ref = req.headers.get('referer');
    if (!ref) return self;
    const u = new URL(ref);
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    return u.host === host || u.host === new URL(siteUrl).host ? cleanPath(u.pathname) : self;
  } catch {
    return self;
  }
}

export async function feedbackFormPage(req: Request, lang: Lang): Promise<Response> {
  // Per request, never prerendered: the time token and the visitor's session belong to this request (a prerendered GET would serve one
  // build-time token, or the build's switch, to everyone).
  await connection();
  if (!feedbackWidgetEnabled()) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  const words = feedbackWords(lang);
  const self = lang === 'es' ? FEEDBACK_PATH_ES : FEEDBACK_PATH;
  const member = !!(await signedInMember());
  return feedbackPage(words, feedbackIntroHtml(words) + feedbackFormHtml({ words, member, page: fromPath(req, self), token: issueFormToken(Date.now()) }));
}

const STATUS: Record<string, number> = { empty: 400, email: 400, message: 400, fast: 400, limited: 429, failed: 503 };

/** The answer to a form post: thank you (with a link back), or the form again with the answers kept and the problem named. */
export function feedbackPostAnswer(o: { lang: Lang; code: 'ok' | FeedbackError; member: boolean; fields: Record<string, unknown> }): Response {
  const words = feedbackWords(o.lang);
  const page = cleanPath(o.fields.page);
  if (o.code === 'ok') return feedbackPage(words, feedbackThanksHtml(words, page));
  const values: FormValues = Object.fromEntries(
    (['missing_trade', 'missing_trade_other', 'app_choice', 'place', 'message', 'email'] as const).map((k) => [k, typeof o.fields[k] === 'string' ? (o.fields[k] as string).slice(0, 2000) : '']),
  );
  return feedbackPage(words, feedbackFormHtml({ words, member: o.member, page, token: issueFormToken(Date.now()), values, error: o.code }), STATUS[o.code] ?? 400);
}
