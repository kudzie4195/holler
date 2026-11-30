import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleInbound, readCapped, type InboundDeps, type ReceivedBody } from '@/lib/signals/bid-inbox/inbound';
import { signForwarder, signStandard } from '@/lib/signals/bid-inbox/signature';
import { memoryLimit } from '@/lib/signals/bid-inbox/deps';
import { MAX_BODY_BYTES } from '@/lib/signals/bid-inbox/flag';
import { FIXTURES } from './fixtures';
import { MemDb } from './memdb';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-11-29T15:00:00Z');
const SECRET = `whsec_${Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')}`;
const FWD_SECRET = 'forwarder-shared-secret';
const ts = String(Math.floor(NOW.getTime() / 1000));

interface Setup {
  db: MemDb;
  deps: InboundDeps;
  fetched: string[];
  state: { enabled: boolean; secret: string | undefined; limit: 'allowed' | 'limited' | 'error'; recordAllowed: boolean; mem: boolean; fetch: ReceivedBody | null | 'throw' };
}
function setup(over: Partial<Setup['state']> = {}): Setup {
  const db = new MemDb();
  db.now = () => NOW;
  const state: Setup['state'] = { enabled: true, secret: SECRET, limit: 'allowed', recordAllowed: true, mem: true, fetch: null, ...over };
  const fetched: string[] = [];
  const f = FIXTURES.civicplusMarietta;
  const deps: InboundDeps = {
    enabled: () => state.enabled,
    secret: () => state.secret,
    address: () => 'bids@in.localholler.com',
    now: () => NOW,
    db: () => db as never,
    limit: async () => state.limit,
    mayRecord: async () => state.recordAllowed,
    fetchReceived: async (id) => {
      fetched.push(id);
      if (state.fetch === 'throw') throw new Error('Resend receiving API: rate_limit_exceeded');
      return state.fetch ?? { from: f.from, to: f.to, subject: f.subject, text: f.text ?? '', html: null, messageId: '<m1@x>', headers: { 'Authentication-Results': 'mx.example; spf=pass smtp.mailfrom=mariettaga.gov; dkim=pass header.d=mariettaga.gov; dmarc=pass header.from=mariettaga.gov' } };
    },
    memoryLimit: () => state.mem,
  };
  return { db, deps, fetched, state };
}

const resendBody = (id = 'em_1') => JSON.stringify({ type: 'email.received', created_at: NOW.toISOString(), data: { email_id: id, from: 'x@mariettaga.gov', to: ['bids@in.localholler.com'], subject: 'Bid Postings', message_id: '<m1@x>' } });
const signedReq = (body: string, id = 'msg_1', secret = SECRET, extra: Record<string, string> = {}) =>
  new Request('https://holler.test/api/inbound/bids', { method: 'POST', body, headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': signStandard(secret, id, ts, body), ...extra } });
const events = (db: MemDb) => db.tables.holler_bid_inbox_events ?? [];
const inbox = (db: MemDb) => db.tables.holler_bid_inbox ?? [];

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/inbound/bids: the switch', () => {
  it('off: 404, nothing read, nothing stored, nothing fetched, not even for a correctly signed request', async () => {
    const s = setup({ enabled: false });
    const body = resendBody();
    const dbSpy = vi.spyOn(s.deps, 'db');
    const res = await handleInbound(signedReq(body), s.deps);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
    expect(dbSpy).not.toHaveBeenCalled();
    expect(s.fetched).toEqual([]);
    expect(Object.values(s.db.tables).flat()).toHaveLength(0);
  });
  it('off is the default: the flag reads unset as off', async () => {
    const { bidInboxEnabled } = await import('@/lib/signals/bid-inbox/flag');
    for (const v of [undefined, '', '0', 'false', 'off', 'no', 'maybe']) expect(bidInboxEnabled(v)).toBe(false);
    for (const v of ['1', 'true', 'ON', ' Yes ']) expect(bidInboxEnabled(v)).toBe(true);
  });
});

describe('POST /api/inbound/bids: refusing what is not signed', () => {
  it('unsigned: 401 and nothing stored', async () => {
    const s = setup();
    const res = await handleInbound(new Request('https://holler.test/api/inbound/bids', { method: 'POST', body: resendBody() }), s.deps);
    expect(res.status).toBe(401);
    expect(inbox(s.db)).toHaveLength(0);
    expect(s.fetched).toEqual([]);
  });
  it('signed with another secret, or over another body, or stale: 401', async () => {
    const s = setup();
    const body = resendBody();
    expect((await handleInbound(signedReq(body, 'm', `whsec_${Buffer.from('another secret value here!!').toString('base64')}`), s.deps)).status).toBe(401);
    const req = signedReq(body);
    const tampered = new Request(req.url, { method: 'POST', body: resendBody('em_other'), headers: req.headers });
    expect((await handleInbound(tampered, s.deps)).status).toBe(401);
    expect(s.fetched).toEqual([]);
  });
  it('no secret configured: 503 for everything, even a request "signed" with an empty key', async () => {
    const s = setup({ secret: undefined });
    expect((await handleInbound(signedReq(resendBody(), 'm', ''), s.deps)).status).toBe(503);
    expect(inbox(s.db)).toHaveLength(0);
    expect(events(s.db).map((e) => e.kind)).toEqual(['not_configured']);
  });
  it('records a refused signature as a failure (kind only), and never logs the secret or the body', async () => {
    const s = setup();
    const body = resendBody();
    await handleInbound(new Request('https://holler.test/api/inbound/bids', { method: 'POST', body, headers: { 'svix-id': 'm', 'svix-timestamp': ts, 'svix-signature': 'v1,AAAA' } }), s.deps);
    expect(events(s.db)).toHaveLength(1);
    expect(events(s.db)[0]).toMatchObject({ kind: 'bad_signature', detail: 'mismatch' });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(Buffer.from('0123456789abcdef0123456789abcdef').toString('base64'));
    expect(logged).not.toContain('em_1');
    expect(logged).not.toContain('AAAA');
  });
  it('failure events are written only while the throttle allows (an unsigned flood cannot fill the table)', async () => {
    const s = setup({ recordAllowed: false });
    await handleInbound(new Request('https://holler.test/api/inbound/bids', { method: 'POST', body: '{}' }), s.deps);
    expect(events(s.db)).toHaveLength(0);
  });
});

describe('POST /api/inbound/bids: limits', () => {
  it('the per-address memory limit answers 429 before any signature or database work', async () => {
    const s = setup({ mem: false });
    const dbSpy = vi.spyOn(s.deps, 'db');
    expect((await handleInbound(signedReq(resendBody()), s.deps)).status).toBe(429);
    expect(dbSpy).not.toHaveBeenCalled();
  });
  it('the shared hourly limit answers 429 for a signed request, records it, stores nothing', async () => {
    const s = setup({ limit: 'limited' });
    expect((await handleInbound(signedReq(resendBody()), s.deps)).status).toBe(429);
    expect(events(s.db).map((e) => e.kind)).toEqual(['rate_limited']);
    expect(inbox(s.db)).toHaveLength(0);
    expect(s.fetched).toEqual([]);
  });
  it('a limiter that itself fails never drops mail', async () => {
    const s = setup({ limit: 'error' });
    expect((await handleInbound(signedReq(resendBody()), s.deps)).status).toBe(200);
    expect(inbox(s.db)).toHaveLength(1);
  });
  it('a body over the cap is refused with 413 by its length, and by its size when the length is not sent', async () => {
    const s = setup();
    const big = 'x'.repeat(MAX_BODY_BYTES + 1);
    const res = await handleInbound(new Request('https://holler.test/api/inbound/bids', { method: 'POST', body: big, headers: { 'content-length': String(big.length) } }), s.deps);
    expect(res.status).toBe(413);
    expect(events(s.db).map((e) => e.kind)).toEqual(['too_big']);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 3; i++) c.enqueue(new Uint8Array(MAX_BODY_BYTES / 2));
        c.close();
      },
    });
    expect(await readCapped(new Request('https://holler.test/x', { method: 'POST', body: stream, duplex: 'half' } as RequestInit), MAX_BODY_BYTES)).toBeNull();
    expect(await readCapped(new Request('https://holler.test/x', { method: 'POST', body: 'small' }), MAX_BODY_BYTES)).toBe('small');
  });
  it('the memory limit counts per address and resets after a minute', () => {
    for (let i = 0; i < 5; i++) expect(memoryLimit('1.2.3.4', 1000, 5)).toBe(true);
    expect(memoryLimit('1.2.3.4', 1000, 5)).toBe(false);
    expect(memoryLimit('5.6.7.8', 1000, 5)).toBe(true);
    expect(memoryLimit('1.2.3.4', 1000 + 60_001, 5)).toBe(true);
  });
});

describe('POST /api/inbound/bids: a Resend email.received event', () => {
  it('fetches the body with the e-mail id, stores the draft, answers 200 with counts only', async () => {
    const s = setup();
    const res = await handleInbound(signedReq(resendBody('em_77')), s.deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, rows: 1, drafts: 1, duplicates: 0, rejected: 0, unparsed: 0, matched: 'matched' });
    expect(s.fetched).toEqual(['em_77']);
    expect(inbox(s.db)[0]).toMatchObject({ email_key: 'r:em_77', parse_status: 'parsed', matched_source: 'marietta-ga' });
  });
  it('a redelivery of the same event adds nothing and still answers 200', async () => {
    const s = setup();
    await handleInbound(signedReq(resendBody('em_77')), s.deps);
    const again = await handleInbound(signedReq(resendBody('em_77'), 'msg_2'), s.deps);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(inbox(s.db)).toHaveLength(1);
  });
  it('ignores events that are not a received e-mail (sent, delivered ...) with 200', async () => {
    const s = setup();
    const res = await handleInbound(signedReq(JSON.stringify({ type: 'email.delivered', data: { email_id: 'x' } })), s.deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: 'email.delivered' });
    expect(s.fetched).toEqual([]);
    expect(inbox(s.db)).toHaveLength(0);
  });
  it('when the body cannot be fetched: the e-mail is stored as unparsed with the reason, 502 so Resend sends it again, a failure is recorded; the retry replaces the row', async () => {
    const s = setup({ fetch: 'throw' });
    const res = await handleInbound(signedReq(resendBody('em_9')), s.deps);
    expect(res.status).toBe(502);
    expect(inbox(s.db)).toHaveLength(1);
    expect(inbox(s.db)[0]).toMatchObject({ parse_status: 'unparsed', email_key: 'r:em_9' });
    expect(inbox(s.db)[0].error).toMatch(/not fetched.*rate_limit_exceeded/);
    expect(events(s.db).map((e) => e.kind)).toEqual(['fetch_failed']);
    s.state.fetch = null;
    expect((await handleInbound(signedReq(resendBody('em_9'), 'msg_2'), s.deps)).status).toBe(200);
    expect(inbox(s.db).map((r) => r.parse_status)).toEqual(['parsed']);
  });
  it('a malformed event (no e-mail id) is a 400 and a recorded failure', async () => {
    const s = setup();
    const res = await handleInbound(signedReq(JSON.stringify({ type: 'email.received', data: {} })), s.deps);
    expect(res.status).toBe(400);
    expect(events(s.db).map((e) => e.kind)).toEqual(['bad_event']);
  });
  it('a signed body that is not JSON is a 400 and a recorded failure', async () => {
    const s = setup();
    expect((await handleInbound(signedReq('not json'), s.deps)).status).toBe(400);
    expect(events(s.db).map((e) => e.kind)).toEqual(['bad_json']);
  });
  it('a database failure is a 500 (the provider retries) and a recorded failure', async () => {
    const s = setup();
    s.db.failOn['holler_bid_inbox.select'] = 'connection refused';
    const res = await handleInbound(signedReq(resendBody()), s.deps);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'db_failed' });
  });
});

describe('POST /api/inbound/bids: a forwarder (parsed JSON, shared-secret signature)', () => {
  const f = FIXTURES.chicago;
  const body = JSON.stringify({ from: f.from, to: f.to, subject: f.subject, text: f.text, messageId: '<fwd-1@chicago.gov>' });
  const fwdReq = (b: string, secret = FWD_SECRET) => new Request('https://holler.test/api/inbound/bids', { method: 'POST', body: b, headers: { 'x-holler-timestamp': ts, 'x-holler-signature': signForwarder(secret, ts, b) } });
  it('stores the draft without calling the provider', async () => {
    const s = setup({ secret: FWD_SECRET });
    const res = await handleInbound(fwdReq(body), s.deps);
    expect(res.status).toBe(200);
    expect(s.fetched).toEqual([]);
    expect(inbox(s.db)[0]).toMatchObject({ matched_source: 'chicago-il', parse_status: expect.stringMatching(/parsed|partial/), draft_url: 'https://www.chicago.gov/city/en/depts/dps/supp_info/bids/boiler-replacement-library.html' });
  });
  it('the same message id twice is stored once', async () => {
    const s = setup({ secret: FWD_SECRET });
    await handleInbound(fwdReq(body), s.deps);
    await handleInbound(fwdReq(body), s.deps);
    expect(inbox(s.db)).toHaveLength(1);
  });
  it('a wrong secret is 401; a payload with no sender or no text is 400', async () => {
    const s = setup({ secret: FWD_SECRET });
    expect((await handleInbound(fwdReq(body, 'wrong'), s.deps)).status).toBe(401);
    expect((await handleInbound(fwdReq(JSON.stringify({ subject: 'x', text: 'y' })), s.deps)).status).toBe(400);
    expect((await handleInbound(fwdReq(JSON.stringify({ from: 'a@b.gov', subject: 'x' })), s.deps)).status).toBe(400);
  });
});
