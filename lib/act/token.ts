/**
 * Round 44 (HOLLER_ACT_ON_CARD): the signed links in the "How did it go?" follow-up email. Built on lib/email/token.ts signScopedToken with
 * one purpose per answer (as the recap links, lib/email/recap-token.ts), so a "Got the job" link can never be replayed as another answer, and
 * none of them is an unsubscribe, verify, outcome or recap token. The token binds ONE member and ONE match.
 */
import { signScopedToken, verifyScopedToken } from '@/lib/email/token';
import type { ActOutcome } from './outcome';

export const ACT_PURPOSES: Record<ActOutcome, string> = { job: 'act-job', quote: 'act-quote', no_luck: 'act-noluck' };
export const ACT_TOKEN_TTL_S = 30 * 24 * 3600;

export function signActToken(outcome: ActOutcome, userId: string, matchId: number, secret: string, nowMs: number): string {
  if (!Number.isSafeInteger(matchId) || matchId <= 0) throw new Error('invalid match');
  if (!userId || userId.includes('|')) throw new Error('invalid user');
  return signScopedToken(ACT_PURPOSES[outcome], `${userId}|${matchId}`, secret, ACT_TOKEN_TTL_S, nowMs);
}

export function verifyActToken(token: string, outcome: ActOutcome, secret: string, nowMs: number = Date.now()): { userId: string; matchId: number } | null {
  const v = verifyScopedToken(token, ACT_PURPOSES[outcome], secret, nowMs);
  if (!v) return null;
  const parts = v.split('|');
  if (parts.length !== 2) return null;
  const matchId = Number(parts[1]);
  if (!parts[0] || !Number.isSafeInteger(matchId) || matchId <= 0) return null;
  return { userId: parts[0], matchId };
}

export function actLink(siteUrl: string, outcome: ActOutcome, userId: string, matchId: number, secret: string, now: Date, lang: 'en' | 'es' = 'en'): string {
  const l = lang === 'en' ? '' : `&l=${lang}`;
  return `${siteUrl.replace(/\/$/, '')}/api/act/outcome?t=${encodeURIComponent(signActToken(outcome, userId, matchId, secret, now.getTime()))}&a=${outcome}${l}`;
}
