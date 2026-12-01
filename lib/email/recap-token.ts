/**
 * Round 40 (HOLLER_WEEKLY_RECAP): the signed links in the Monday recap. Built on lib/email/token.ts signScopedToken: one purpose per
 * action, so a "Yes, a job" link can never be replayed as "Switch to recap only", and none of them is an unsubscribe or a verify token.
 * The token carries the member id and its expiry only; the week an answer is about is the day the link was signed (expiry minus its
 * lifetime), which is the Monday the recap went out.
 */
import { signScopedToken, verifyScopedToken } from './token';

export type RecapAnswer = 'job' | 'quote' | 'not_yet';
export type RecapMode = 'recap_only' | 'instant';
export const RECAP_PURPOSES = { job: 'recap-job', quote: 'recap-quote', not_yet: 'recap-notyet', recap_only: 'recap-only', instant: 'recap-all' } as const;
export type RecapAction = keyof typeof RECAP_PURPOSES;
export const RECAP_ACTIONS = Object.keys(RECAP_PURPOSES) as RecapAction[];

/** A feedback link works for 14 days (the answer is about one week); a mode link for 60. */
export const RECAP_FEEDBACK_TTL_S = 14 * 24 * 3600;
export const RECAP_MODE_TTL_S = 60 * 24 * 3600;

export function isRecapAction(v: unknown): v is RecapAction {
  return typeof v === 'string' && (RECAP_ACTIONS as string[]).includes(v);
}

export function isModeAction(a: RecapAction): a is RecapMode {
  return a === 'recap_only' || a === 'instant';
}

export function recapTtl(action: RecapAction): number {
  return isModeAction(action) ? RECAP_MODE_TTL_S : RECAP_FEEDBACK_TTL_S;
}

export function signRecapToken(action: RecapAction, userId: string, secret: string, nowMs: number): string {
  return signScopedToken(RECAP_PURPOSES[action], userId, secret, recapTtl(action), nowMs);
}

export function recapLink(siteUrl: string, action: RecapAction, userId: string, secret: string, now: Date): string {
  return `${siteUrl.replace(/\/$/, '')}/api/alerts/recap?t=${encodeURIComponent(signRecapToken(action, userId, secret, now.getTime()))}&a=${action}`;
}

/**
 * The member id and the week (YYYY-MM-DD, the UTC day the link was signed) of an authentic, unexpired link for exactly this action.
 * Null for anything else.
 */
export function verifyRecapToken(token: string, action: RecapAction, secret: string, nowMs: number = Date.now()): { userId: string; weekOf: string } | null {
  const userId = verifyScopedToken(token, RECAP_PURPOSES[action], secret, nowMs);
  if (!userId) return null;
  try {
    const payload = token.split('.')[0];
    const decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const exp = Number(decoded.split(':')[2]);
    if (!Number.isFinite(exp)) return null;
    return { userId, weekOf: new Date(exp - recapTtl(action) * 1000).toISOString().slice(0, 10) };
  } catch {
    return null;
  }
}
