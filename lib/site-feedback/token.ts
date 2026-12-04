import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { MAX_FORM_HOURS, MIN_FORM_SECONDS } from './model';

/**
 * Round 49: the form's time token, for the "minimum time on the form" spam check. "<ms>.<mac>": the server time the form was handed out,
 * signed with the server secret (CRON_SECRET, read at call time, as lib/auth/limits.ts rateDigest), so a bot cannot back-date it. Only
 * without a secret (tests, a dev box) is it a plain sha256. Server only. The /feedback page puts one in the form; the dialog asks
 * GET /api/site-feedback for one when it opens.
 */
function mac(ms: string, secret: string | undefined): string {
  const h = secret ? createHmac('sha256', secret).update(`holler-feedback:v1:${ms}`) : createHash('sha256').update(`holler-feedback:v1:${ms}`);
  return h.digest('hex').slice(0, 32);
}

export function issueFormToken(now: number, secret: string | undefined = process.env.CRON_SECRET): string {
  const ms = String(Math.floor(now));
  return `${ms}.${mac(ms, secret)}`;
}

/** 'ok', 'fast' (sent sooner than MIN_FORM_SECONDS after it was handed out) or 'bad' (missing, forged, from the future or too old). */
export function checkFormToken(token: unknown, now: number, secret: string | undefined = process.env.CRON_SECRET): 'ok' | 'fast' | 'bad' {
  if (typeof token !== 'string') return 'bad';
  const m = /^(\d{12,15})\.([0-9a-f]{32})$/.exec(token.trim());
  if (!m) return 'bad';
  const want = Buffer.from(mac(m[1], secret));
  const got = Buffer.from(m[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'bad';
  const age = now - Number(m[1]);
  if (age < -60_000 || age > MAX_FORM_HOURS * 3_600_000) return 'bad';
  return age < MIN_FORM_SECONDS * 1000 ? 'fast' : 'ok';
}
