import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Who may post to /api/inbound/bids (round 37). Two ways to prove a request is signed with HOLLER_BID_INBOX_WEBHOOK_SECRET; anything
 * else is refused (401). The body that is signed is the RAW request text, never a re-serialized copy.
 *
 *  1. Standard Webhooks, the scheme Resend uses (Svix compatible): headers svix-id, svix-timestamp, svix-signature (or the webhook-*
 *     names). The key is the base64 text after "whsec_"; the signature is "v1,<base64 HMAC-SHA256 of `${id}.${timestamp}.${body}`>", one
 *     or several separated by spaces. Checked against the same library Resend's SDK uses in tests/bid-inbox/signature.test.ts.
 *  2. A forwarder (Cloudflare Email Routing worker, any mail relay): headers x-holler-timestamp (unix seconds) and x-holler-signature
 *     ("sha256=<hex HMAC-SHA256 of `${timestamp}.${body}`>" keyed with the secret text as it is). Same five minute window.
 *
 * Compared in constant time. A missing secret refuses everything. Nothing here logs the secret or a signature.
 */

export const TOLERANCE_SECONDS = 300;

function equalText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function freshTimestamp(raw: string | null, now: Date): boolean {
  if (!raw || !/^\d{9,12}$/.test(raw.trim())) return false;
  return Math.abs(now.getTime() / 1000 - Number(raw)) <= TOLERANCE_SECONDS;
}

export type Signed = { ok: true; scheme: 'standard' | 'holler' } | { ok: false; reason: 'no_secret' | 'no_signature' | 'stale' | 'mismatch' };

/** The signing key of a Standard Webhooks secret: the base64 text after "whsec_" (the whole text when there is no prefix). */
export function standardKey(secret: string): Buffer {
  return Buffer.from(secret.trim().replace(/^whsec_/, ''), 'base64');
}

/** The Standard Webhooks signature header value for a body (used by the tests; the same bytes Resend sends). */
export function signStandard(secret: string, id: string, timestamp: string, body: string): string {
  return `v1,${createHmac('sha256', standardKey(secret)).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

export function signForwarder(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export function verifyInbound(input: { body: string; headers: Pick<Headers, 'get'>; secret: string | undefined; now: Date }): Signed {
  const secret = (input.secret ?? '').trim();
  if (!secret) return { ok: false, reason: 'no_secret' };
  const h = input.headers;
  const id = h.get('svix-id') ?? h.get('webhook-id');
  const ts = h.get('svix-timestamp') ?? h.get('webhook-timestamp');
  const sig = h.get('svix-signature') ?? h.get('webhook-signature');
  if (id && ts && sig) {
    if (!freshTimestamp(ts, input.now)) return { ok: false, reason: 'stale' };
    const key = standardKey(secret);
    if (key.length === 0) return { ok: false, reason: 'mismatch' };
    const want = createHmac('sha256', key).update(`${id}.${ts.trim()}.${input.body}`).digest('base64');
    const ok = sig
      .split(' ')
      .map((p) => p.trim())
      .filter((p) => p.startsWith('v1,'))
      .some((p) => equalText(p.slice(3), want));
    return ok ? { ok: true, scheme: 'standard' } : { ok: false, reason: 'mismatch' };
  }
  const fts = h.get('x-holler-timestamp');
  const fsig = h.get('x-holler-signature');
  if (fts && fsig) {
    if (!freshTimestamp(fts, input.now)) return { ok: false, reason: 'stale' };
    const want = createHmac('sha256', secret).update(`${fts.trim()}.${input.body}`).digest('hex');
    return equalText(fsig.trim().replace(/^sha256=/i, '').toLowerCase(), want) ? { ok: true, scheme: 'holler' } : { ok: false, reason: 'mismatch' };
  }
  return { ok: false, reason: 'no_signature' };
}
