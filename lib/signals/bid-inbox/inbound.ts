import { clientIp } from '@/lib/auth/limits';
import type { HitResult } from '@/lib/auth/ratelimit';
import type { Db } from '@/lib/signals/store';
import { MAX_BODY_BYTES } from './flag';
import { authFromHeaders, authFromPayload } from './auth';
import { contentKey, ingestEmail, MAX_HTML_CHARS, MAX_PLAIN_CHARS, type InboundEmail } from './ingest';
import { verifyInbound } from './signature';
import { recordEvent, type FailureKind } from './store';
import { clip, stripLoneSurrogates } from './text';
import { createHash } from 'node:crypto';

/**
 * POST /api/inbound/bids, written against injected dependencies so every branch is tested without Next, a database or the network
 * (round 37). Order, and why:
 *   1. switch off -> 404, before anything is read (nothing is stored);
 *   2. a cheap per-address limit held in memory (an unsigned flood costs no database call);
 *   3. body size cap (413), then the signature (401; no secret configured -> 503);
 *   4. only a SIGNED request reaches the database: the shared rate limit (429, the provider retries later), then the parse and store.
 * Failures that reach the owner (bad signature, too big, rate limited, bad payload, provider fetch or database failure) are written to
 * holler_bid_inbox_events (kind and a short note, never content), at most 30 an hour per kind, and counted in the owner health e-mail.
 * Nothing in the e-mail is ever followed, fetched or sent anywhere; no secret or body is logged.
 */

export interface ReceivedBody {
  from: string | null;
  to: string[];
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  /** The message headers as the receiving server wrote them (Authentication-Results, Received-SPF). Null when none came back. */
  headers?: Record<string, string> | null;
}

export interface InboundDeps {
  enabled: () => boolean;
  secret: () => string | undefined;
  address: () => string | null;
  now: () => Date;
  db: () => Db;
  /** The shared limit for signed requests. 'error' (the limiter itself failed) lets the request through: an e-mail is never dropped for that. */
  limit: (db: Db) => Promise<HitResult>;
  /** Throttle for writing failure events (an unsigned flood must not fill the table). */
  mayRecord: (db: Db, kind: FailureKind) => Promise<boolean>;
  /** Resend: the body of a received e-mail, fetched with the API key. Null or a throw means it could not be fetched. */
  fetchReceived: (emailId: string) => Promise<ReceivedBody | null>;
  memoryLimit: (ip: string, now: number) => boolean;
}

const json = (body: unknown, status: number): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** The request body as text, at most `max` bytes. Null when it is bigger (reading stops at the cap). */
export async function readCapped(req: Request, max: number): Promise<string | null> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(len) && len > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

// Every string from a payload is cut to its limit first and cleaned of lone surrogates (a forwarder's JSON "\ud800" is accepted by
// JSON.parse and refused by Postgres), so nothing downstream ever meets more than the limit or a character the database refuses.
const str = (v: unknown, max: number): string => (typeof v === 'string' ? stripLoneSurrogates(clip(v, max)) : '');
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => str(x, 320)).slice(0, 20) : typeof v === 'string' ? [str(v, 320)] : []);

export async function handleInbound(req: Request, d: InboundDeps): Promise<Response> {
  if (!d.enabled()) return new Response(null, { status: 404 });
  const now = d.now();
  if (!d.memoryLimit(clientIp(req), now.getTime())) return json({ error: 'rate_limited' }, 429);

  let db: Db | null = null;
  const dbOnce = (): Db | null => {
    if (db) return db;
    try {
      db = d.db();
    } catch {
      db = null;
    }
    return db;
  };
  const fail = async (kind: FailureKind, detail?: string): Promise<void> => {
    console.warn(`[bid-inbox] ${kind}`);
    const c = dbOnce();
    if (!c) return;
    try {
      if (await d.mayRecord(c, kind)) await recordEvent(c, kind, detail);
    } catch {
      /* a failure to record a failure changes nothing */
    }
  };

  const body = await readCapped(req, MAX_BODY_BYTES);
  if (body === null) {
    await fail('too_big');
    return json({ error: 'too_big' }, 413);
  }
  const secret = d.secret();
  if (!secret || !secret.trim()) {
    await fail('not_configured');
    return json({ error: 'not_configured' }, 503);
  }
  const signed = verifyInbound({ body, headers: req.headers, secret, now });
  if (!signed.ok) {
    await fail('bad_signature', signed.reason);
    return json({ error: 'unauthorized' }, 401);
  }

  const c = dbOnce();
  if (!c) return json({ error: 'not_configured' }, 503);
  try {
    if ((await d.limit(c)) === 'limited') {
      await fail('rate_limited');
      return json({ error: 'rate_limited' }, 429);
    }
  } catch {
    /* the limiter being down must not drop mail */
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    await fail('bad_json');
    return json({ error: 'bad_json' }, 400);
  }
  if (!payload || typeof payload !== 'object') {
    await fail('bad_json');
    return json({ error: 'bad_json' }, 400);
  }
  const p = payload as Record<string, unknown>;

  let email: InboundEmail;
  let fetchFailed = false;
  if (typeof p.type === 'string') {
    // Resend: a webhook event. Only a received e-mail matters; other events (sent, delivered ...) are acknowledged and ignored.
    if (p.type !== 'email.received') return json({ ok: true, ignored: p.type.slice(0, 40) }, 200);
    const data = (p.data && typeof p.data === 'object' ? p.data : {}) as Record<string, unknown>;
    const id = str(data.email_id, 80);
    if (!id) {
      await fail('bad_event');
      return json({ error: 'bad_event' }, 400);
    }
    let got: ReceivedBody | null = null;
    let reason = 'no body returned';
    try {
      got = await d.fetchReceived(id);
    } catch (e) {
      reason = e instanceof Error ? e.message.slice(0, 120) : 'fetch error';
    }
    if (!got) fetchFailed = true;
    email = {
      emailKey: `r:${id}`,
      from: got?.from ? str(got.from, 400) : str(data.from, 400) || null,
      subject: got?.subject ? str(got.subject, 1000) : str(data.subject, 400),
      text: str(got?.text, MAX_PLAIN_CHARS),
      html: got?.html ? str(got.html, MAX_HTML_CHARS) : null,
      to: got?.to?.length ? strList(got.to) : strList(data.to).concat(strList(data.received_for)),
      auth: authFromHeaders(got?.headers),
      ...(got ? {} : { bodyError: reason }),
    };
  } else {
    // A forwarder: the parsed message as JSON { from, to, subject, text, html, messageId }.
    const text = str(p.text, MAX_PLAIN_CHARS);
    const html = typeof p.html === 'string' ? str(p.html, MAX_HTML_CHARS) : null;
    const from = str(p.from, 400) || null;
    if (!from || (!text && !html)) {
      await fail('bad_event');
      return json({ error: 'bad_event' }, 400);
    }
    const subject = str(p.subject, 400);
    const to = strList(p.to);
    const mid = str(p.messageId ?? p.message_id, 300);
    email = { emailKey: mid ? `m:${createHash('sha256').update(mid).digest('hex').slice(0, 40)}` : contentKey({ from, subject, text: text || html || '', to }), from, subject, text, html, to, auth: authFromPayload(p) };
  }

  try {
    const out = await ingestEmail({ db: c, now, address: d.address() }, email);
    if (fetchFailed) {
      // The e-mail is stored (as unparsed, with the reason). A non-2xx makes the provider deliver it again, and the next delivery replaces it.
      await fail('fetch_failed', email.bodyError ?? undefined);
      return json({ error: 'fetch_failed' }, 502);
    }
    return json(out.kind === 'already' ? { ok: true, duplicate: true } : { ok: true, rows: out.rows, drafts: out.drafts, duplicates: out.duplicates, rejected: out.rejected, unparsed: out.unparsed, matched: out.matched }, 200);
  } catch {
    await fail('db_failed');
    return json({ error: 'db_failed' }, 500);
  }
}
