import 'server-only';
import { Resend } from 'resend';
import { hit } from '@/lib/auth/ratelimit';
import { createAdminClient } from '@/lib/supabase/admin';
import { BID_INBOX_SECRET_ENV, bidInboxAddress, bidInboxEnabled } from './flag';
import type { InboundDeps, ReceivedBody } from './inbound';

/** Signed requests per hour for the whole inbox. 86 governments send a few e-mails a day; a burst past this is a loop or an attack, and the provider retries a 429 later. */
export const INBOX_PER_HOUR = 300;
/** Failure events written per kind per hour (the rest are still counted in the log line, never stored). */
export const FAILURE_RECORDS_PER_HOUR = 30;
/** Requests per address per minute, counted in memory before any signature or database work. */
export const MEMORY_PER_MINUTE = 120;

const buckets = new Map<string, { n: number; reset: number }>();

/** True while the address is under its per-minute allowance. Per server instance; it only has to make an unsigned flood cheap. */
export function memoryLimit(ip: string, nowMs: number, max = MEMORY_PER_MINUTE): boolean {
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset <= nowMs) buckets.delete(k);
  const b = buckets.get(ip);
  if (!b || b.reset <= nowMs) {
    buckets.set(ip, { n: 1, reset: nowMs + 60_000 });
    return true;
  }
  b.n += 1;
  return b.n <= max;
}

/** The body of a received e-mail from Resend's receiving API (needs HOLLER_BID_INBOX_RESEND_KEY, a Resend key with full access; falls back to the sending key, which Resend refuses with restricted_api_key). Images stay as cid references (small). */
async function fetchFromResend(emailId: string): Promise<ReceivedBody | null> {
  const key = process.env.HOLLER_BID_INBOX_RESEND_KEY || process.env.RESEND_API_KEY || process.env.resend_api_key_holler;
  if (!key) throw new Error('HOLLER_BID_INBOX_RESEND_KEY is not set');
  const resend = new Resend(key);
  const { data, error } = await resend.emails.receiving.get(emailId, { html_format: 'cid' });
  if (error || !data) throw new Error(`Resend receiving API: ${error?.name ?? 'no data'}`);
  return {
    from: data.from ?? null,
    to: [...(data.to ?? []), ...(data.received_for ?? [])],
    subject: data.subject ?? '',
    text: data.text ?? '',
    html: data.html ?? null,
    messageId: data.message_id ?? null,
    headers: data.headers ?? null,
  };
}

export function inboundDeps(): InboundDeps {
  return {
    enabled: () => bidInboxEnabled(),
    secret: () => process.env[BID_INBOX_SECRET_ENV],
    address: () => bidInboxAddress(),
    now: () => new Date(),
    db: () => createAdminClient(),
    limit: (db) => hit([{ key: 'bidinbox:in', max: INBOX_PER_HOUR, windowSeconds: 3600 }], db),
    mayRecord: async (db, kind) => (await hit([{ key: `bidinbox:fail:${kind}`, max: FAILURE_RECORDS_PER_HOUR, windowSeconds: 3600 }], db)) === 'allowed',
    fetchReceived: fetchFromResend,
    memoryLimit: (ip, now) => memoryLimit(ip, now),
  };
}
