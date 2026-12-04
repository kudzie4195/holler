import { CATEGORY_IDS } from '@/lib/signals/categories';

/**
 * Round 49: the site feedback form's answers and their checks. Pure and client-safe (the dialog, the /feedback page, the API route and the
 * tests all use it). Matches supabase/migrations/0048_holler_feedback.sql: every value written here passes that table's CHECK constraints.
 *
 * All questions are optional, but at least one must be answered (a trade, an app choice, a place or a message). The email is kept only
 * for a signed-out visitor; a signed-in member is linked by user id and any email they type is dropped.
 */
export const APP_CHOICES = ['iphone', 'android', 'web', 'unsure'] as const;
export type AppChoice = (typeof APP_CHOICES)[number];
export const OTHER_TRADE = 'other';

export const MESSAGE_MAX = 1000;
export const OTHER_MAX = 80;
export const PLACE_MAX = 80;
export const EMAIL_MAX = 254;
export const PATH_MAX = 200;

/** Seconds a person needs at least between opening the form and sending it. */
export const MIN_FORM_SECONDS = 3;
/**
 * A form token older than this is refused (review P2-3: a short window, so one token cannot feed a bot for a day; the per-IP limit stays).
 * The dialog asks for a fresh token each time it opens, and the no-JavaScript page answers a refused post with the form and a new one.
 */
export const MAX_FORM_HOURS = 2;

export type FeedbackError = 'empty' | 'email' | 'message' | 'fast' | 'limited' | 'failed';
export const FEEDBACK_ERRORS: readonly FeedbackError[] = ['empty', 'email', 'message', 'fast', 'limited', 'failed'];

export interface FeedbackRow {
  user_id: string | null;
  lang: 'en' | 'es';
  page_path: string;
  missing_trade: string | null;
  missing_trade_other: string | null;
  app_choice: AppChoice | null;
  place: string | null;
  message: string | null;
  email: string | null;
}

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** True when a text has something a person can see: not only spaces, format characters (zero-width, bidi marks) or separators. */
export function hasVisible(text: string): boolean {
  return text.replace(/[\p{Cf}\p{Z}\s\p{Cc}]+/gu, '') !== '';
}

/** One line, no control characters, trimmed; '' when nothing in it is visible. */
function line(v: unknown, max: number): string {
  const out = str(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return hasVisible(out) ? out : '';
}

/** The page the form was sent from: a site path only, never a query string, a fragment or another host. "/" when unusable. */
export function cleanPath(v: unknown): string {
  const raw = str(v).trim();
  let p = raw;
  try {
    if (/^https?:\/\//i.test(raw)) p = new URL(raw).pathname;
  } catch {
    return '/';
  }
  p = p.split(/[?#]/)[0];
  if (!p.startsWith('/') || p.startsWith('//')) return '/';
  if (!/^\/[A-Za-z0-9/_\-.~%]*$/.test(p)) return '/';
  return p.slice(0, PATH_MAX);
}

export function isAppChoice(v: unknown): v is AppChoice {
  return typeof v === 'string' && (APP_CHOICES as readonly string[]).includes(v);
}

export function isTradeChoice(v: unknown): boolean {
  return typeof v === 'string' && (v === OTHER_TRADE || (CATEGORY_IDS as readonly string[]).includes(v));
}

/**
 * Checks the answers. `signedIn` drops the email (a member is linked by id). Returns the row to store or the first problem. A message over
 * the limit is refused, not cut: the person sees what to fix.
 */
export function parseFeedback(
  input: Record<string, unknown>,
  ctx: { userId: string | null },
): { ok: true; row: FeedbackRow } | { ok: false; error: FeedbackError } {
  const trade = isTradeChoice(input.missing_trade) ? (input.missing_trade as string) : null;
  const other = trade === OTHER_TRADE ? line(input.missing_trade_other, OTHER_MAX) || null : null;
  const app = isAppChoice(input.app_choice) ? input.app_choice : null;
  const place = line(input.place, PLACE_MAX) || null;
  const rawMessage = str(input.message).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, '').trim();
  if (rawMessage.length > MESSAGE_MAX) return { ok: false, error: 'message' };
  // A message of only invisible characters (zero-width, bidi marks, spaces) is no answer (review P2-7).
  const message = hasVisible(rawMessage) ? rawMessage : null;
  if (!trade && !app && !place && !message) return { ok: false, error: 'empty' };
  let email: string | null = null;
  if (!ctx.userId) {
    const e = str(input.email).trim();
    if (e) {
      if (e.length > EMAIL_MAX || !EMAIL_RE.test(e)) return { ok: false, error: 'email' };
      email = e.toLowerCase();
    }
  }
  return {
    ok: true,
    row: {
      user_id: ctx.userId,
      lang: input.lang === 'es' ? 'es' : 'en',
      page_path: cleanPath(input.page),
      missing_trade: trade,
      missing_trade_other: other,
      app_choice: app,
      place,
      message,
      email,
    },
  };
}
