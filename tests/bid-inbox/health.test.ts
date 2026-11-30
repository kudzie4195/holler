import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHealthEmail, planHealth, type HealthCounts } from '@/lib/email/health';
import { bidInboxReadError, loadBidInboxHealth, planBidInboxHealth, type HealthInput } from '@/lib/signals/bid-inbox/health';
import { ALERT_SOURCES } from '@/lib/signals/bid-inbox/sources';
import { FakeDb } from '../ops/fakedb';
import { MemDb } from './memdb';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-12-20T13:03:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const base = (o: Partial<HealthInput> = {}): HealthInput => ({ waiting: 0, unparsed: 0, unmatched: 0, lastBySource: {}, lastAny: null, firstActivity: null, failures24h: 0, failureKinds: {}, signupDate: null, now: NOW, ...o });
const allSources = (iso: string) => Object.fromEntries(ALERT_SOURCES.map((s) => [s.id, iso]));
afterEach(() => vi.unstubAllEnvs());

describe('the three health lines', () => {
  it('"bid inbox: N emails waiting, M unparsed"', () => {
    expect(planBidInboxHealth(base({ waiting: 7, unparsed: 2 })).lines[0]).toBe('bid inbox: 7 emails waiting, 2 unparsed');
    expect(planBidInboxHealth(base({ waiting: 1, unparsed: 0 })).lines[0]).toBe('bid inbox: 1 email waiting, 0 unparsed');
    expect(planBidInboxHealth(base()).lines[0]).toBe('bid inbox: 0 emails waiting, 0 unparsed');
  });

  it('"webhook failures in the last day: N", with the kinds when there are any', () => {
    expect(planBidInboxHealth(base()).lines.at(-1)).toBe('webhook failures in the last day: 0');
    const r = planBidInboxHealth(base({ failures24h: 5, failureKinds: { bad_signature: 4, too_big: 1 } }));
    expect(r.lines.find((l) => l.startsWith('webhook failures'))).toBe('webhook failures in the last day: 5 (refused signature 4, too big 1)');
    expect(r.webhookFailures24h).toBe(5);
    expect(r.attention).toBe(true);
  });

  it('"alert sources quiet for 21+ days: <names>" lists each government whose last e-mail is 21 days old or more', () => {
    const last = allSources(ago(2));
    last['marietta-ga'] = ago(22);
    last['chicago-il'] = ago(21);
    last['apopka-fl'] = ago(20);
    const r = planBidInboxHealth(base({ lastBySource: last, lastAny: ago(2), firstActivity: ago(60) }));
    expect(r.quiet.map((q) => q.id)).toEqual(['chicago-il', 'marietta-ga']);
    expect(r.lines.find((l) => l.startsWith('alert sources quiet'))).toBe('alert sources quiet for 21+ days: Chicago, IL; Marietta, GA');
  });

  it('says "none" when every source has been heard from', () => {
    const r = planBidInboxHealth(base({ lastBySource: allSources(ago(3)), lastAny: ago(1), firstActivity: ago(60) }));
    expect(r.lines).toContain('alert sources quiet for 21+ days: none');
    expect(r.quiet).toEqual([]);
  });
});

describe('what "quiet" means', () => {
  it('a source that never sent anything is quiet 21 days after the first thing the inbox ever received', () => {
    const last = { 'marietta-ga': ago(1) };
    const young = planBidInboxHealth(base({ lastBySource: last, lastAny: ago(1), firstActivity: ago(20) }));
    expect(young.quiet).toEqual([]);
    const old = planBidInboxHealth(base({ lastBySource: last, lastAny: ago(1), firstActivity: ago(30) }));
    expect(old.quiet).toHaveLength(ALERT_SOURCES.length - 1);
    expect(old.quiet.every((q) => q.lastReceivedAt === null && q.days === 30)).toBe(true);
    expect(old.quietClock).toBe('first_activity');
  });

  it('HOLLER_BID_INBOX_SIGNUP_DATE starts the clock for a source that never sent anything, ahead of first activity', () => {
    const r = planBidInboxHealth(base({ signupDate: new Date('2026-11-01T00:00:00Z'), firstActivity: ago(5), lastBySource: { 'marietta-ga': ago(1) }, lastAny: ago(1) }));
    expect(r.quietClock).toBe('signup_date');
    expect(r.quiet).toHaveLength(ALERT_SOURCES.length - 1);
    expect(r.quiet[0].days).toBeGreaterThanOrEqual(49);
  });

  it('with no e-mail, no failure and no sign-up date the clock cannot start, and the line says so (never left out)', () => {
    const r = planBidInboxHealth(base());
    expect(r.quietClock).toBe('unknown');
    expect(r.lines).toContain('alert sources quiet for 21+ days: not known yet (no email has arrived, and HOLLER_BID_INBOX_SIGNUP_DATE is not set)');
  });

  it('no e-mail from ANY source for a week is its own line and puts the inbox in the subject', () => {
    const r = planBidInboxHealth(base({ lastBySource: {}, lastAny: ago(9), firstActivity: ago(9) }));
    expect(r.lines.some((l) => l.includes('no email from any source for 9 days'))).toBe(true);
    expect(r.attention).toBe(true);
    expect(planBidInboxHealth(base({ lastAny: ago(2), firstActivity: ago(2) })).lines.some((l) => l.includes('no email from any source'))).toBe(false);
  });

  it('e-mails from no known government are a line of their own', () => {
    expect(planBidInboxHealth(base({ waiting: 3, unmatched: 2 })).lines[1]).toBe('bid inbox: 2 waiting emails from no known government (check the sender, add the source)');
  });
});

describe('reading the numbers from the database', () => {
  const row = (o: Record<string, unknown>) => ({ received_at: ago(1), state: 'new', parse_status: 'parsed', match_status: 'matched', matched_source: 'marietta-ga', ...o });

  it('counts waiting and unparsed, the unmatched, the quiet sources and the failures of the last day', async () => {
    const db = new MemDb();
    db.tables.holler_bid_inbox = [
      { id: 1, ...row({ received_at: ago(40), matched_source: 'chicago-il', state: 'published' }) },
      { id: 2, ...row({}) },
      { id: 3, ...row({ parse_status: 'partial', matched_source: 'apopka-fl' }) },
      { id: 4, ...row({ parse_status: 'unparsed', match_status: 'unmatched', matched_source: null }) },
      { id: 5, ...row({ parse_status: 'duplicate' }) },
      { id: 6, ...row({ state: 'dismissed' }) },
    ];
    db.tables.holler_bid_inbox_events = [
      { id: 1, at: ago(0.2), kind: 'bad_signature' },
      { id: 2, at: ago(0.5), kind: 'bad_signature' },
      { id: 3, at: ago(0.9), kind: 'fetch_failed' },
      { id: 4, at: ago(3), kind: 'too_big' },
    ];
    const h = await loadBidInboxHealth(db as never, NOW);
    expect(h.status).toBe('ok');
    expect(h.waiting).toBe(3);
    expect(h.unparsed).toBe(1);
    expect(h.unmatched).toBe(1);
    expect(h.webhookFailures24h).toBe(3);
    expect(h.failureKinds).toEqual({ bad_signature: 2, fetch_failed: 1 });
    // Chicago last wrote 40 days ago: quiet. Marietta and Apopka wrote yesterday: not quiet. Everyone else never wrote, and the first
    // thing the inbox saw was 40 days ago, so they are quiet too.
    expect(h.quiet.find((q) => q.id === 'chicago-il')).toMatchObject({ days: 40 });
    expect(h.quiet.find((q) => q.id === 'marietta-ga')).toBeUndefined();
    expect(h.quiet.find((q) => q.id === 'apopka-fl')).toBeUndefined();
    expect(h.quiet).toHaveLength(ALERT_SOURCES.length - 2);
    expect(h.lines[0]).toBe('bid inbox: 3 emails waiting, 1 unparsed');
    expect(h.lines).toContain('webhook failures in the last day: 3 (refused signature 2, body not fetched 1)');
  });

  it('works on the same query builder the production route uses (FakeDb)', async () => {
    const db = new FakeDb({ holler_bid_inbox: [{ id: 1, ...row({}) }], holler_bid_inbox_events: [] });
    const h = await loadBidInboxHealth(db as never, NOW);
    expect(h.status).toBe('ok');
    expect(h.waiting).toBe(1);
  });

  it('a read error is not silent: the report says the inbox could not be read and the subject follows', async () => {
    const db = new MemDb();
    db.failOn['holler_bid_inbox.select'] = 'relation "holler_bid_inbox" does not exist';
    const h = await loadBidInboxHealth(db as never, NOW);
    expect(h.status).toBe('error');
    expect(h.lines[0]).toMatch(/^bid inbox: could not be read \(.*does not exist\)\. Is migration 0042 run\?/);
    expect(h.attention).toBe(true);
    expect(bidInboxReadError('x').lines).toHaveLength(1);
  });
});

describe('the owner health e-mail', () => {
  const counts: HealthCounts = { newSignups24h: 0, activeSubscribers: 0, trialing: 0, usersEmailed24h: 0 };
  const report = () => planHealth({ adapters: [], runs: [], counts, now: NOW });

  it('prints every bid inbox line, in plain text and HTML, and puts a failure in the subject', () => {
    const r = report();
    r.bidInbox = planBidInboxHealth(base({ waiting: 4, unparsed: 1, failures24h: 2, failureKinds: { db_failed: 2 }, lastAny: ago(1), firstActivity: ago(40), lastBySource: { 'marietta-ga': ago(1) } }));
    const mail = renderHealthEmail(r);
    for (const line of r.bidInbox.lines) {
      expect(mail.text).toContain(`- ${line}`);
      expect(mail.html).toContain(`<li>${line.replace(/&/g, '&amp;')}</li>`);
    }
    expect(mail.text).toContain('Bid inbox');
    expect(mail.subject).toMatch(/bid inbox needs attention/);
  });

  it('never drops a line, however many problem lines the report has (the quiet names are not cut)', () => {
    const r = report();
    r.problems = Array.from({ length: 60 }, (_, i) => `src-${i}: errored on its latest run: timeout ${i} unique cause ${i}`);
    r.problemCount = 60;
    r.bidInbox = planBidInboxHealth(base({ waiting: 1, firstActivity: ago(60), lastAny: ago(1), lastBySource: { 'marietta-ga': ago(1) } }));
    const mail = renderHealthEmail(r, 5);
    expect(r.bidInbox.quiet).toHaveLength(ALERT_SOURCES.length - 1);
    for (const q of r.bidInbox.quiet) expect(mail.text).toContain(q.name);
    expect(mail.text).toContain('webhook failures in the last day: 0');
  });

  it('is absent while the switch is off (bidInbox null) and a quiet inbox leaves the subject alone', () => {
    const off = renderHealthEmail(report());
    expect(off.text).not.toContain('Bid inbox');
    const r = report();
    r.bidInbox = planBidInboxHealth(base({ lastBySource: allSources(ago(2)), lastAny: ago(1), firstActivity: ago(50) }));
    expect(renderHealthEmail(r).subject).toBe('Holler health: all sources OK');
    expect(renderHealthEmail(r).text).toContain('- bid inbox: 0 emails waiting, 0 unparsed');
  });

  it('puts the attention words after an existing problem subject instead of replacing it', () => {
    const r = planHealth({ adapters: [{ id: 'nws', label: 'NWS', kind: 'alert', cadenceMinutes: 15 }], runs: [], counts, now: NOW });
    r.bidInbox = bidInboxReadError('boom');
    expect(renderHealthEmail(r).subject).toMatch(/needs? attention; bid inbox needs attention$/);
  });
});

describe('GET /api/cron/health with the bid inbox', () => {
  const sendEmail = vi.fn();
  async function load(env: Record<string, string>, db: FakeDb) {
    vi.resetModules();
    sendEmail.mockReset();
    sendEmail.mockResolvedValue({ ok: true, id: 'em_1' });
    vi.stubEnv('CRON_SECRET', 's3cret');
    vi.stubEnv('ADMIN_EMAIL', 'me@x.com');
    vi.stubEnv('SUPPORT_EMAIL', '');
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const withRpc = db as FakeDb & { rpc?: (fn: string) => Promise<{ data: unknown; error: { code: string } | null }> };
    withRpc.rpc ??= async (fn: string) => (fn === 'holler_trial_db_check' ? { data: { default_days: 30, stamp_cap_days: 30, guard_cap_days: 30 }, error: null } : { data: null, error: { code: 'PGRST202' } });
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => db }));
    vi.doMock('@/lib/signals/registry', () => ({ ALL_ADAPTERS: [{ id: 'nws', label: 'NWS alerts', kind: 'alert', cadenceMinutes: 15, sourceUrl: 'x', fetch: async () => [] }] }));
    vi.doMock('@/lib/email', async (orig) => ({ ...(await orig<typeof import('../../lib/email')>()), sendEmail }));
    const { GET } = await import('../../app/api/cron/health/route');
    return GET(new Request('http://x.test/api/cron/health', { headers: { authorization: 'Bearer s3cret' } }));
  }
  const runs = () => Array.from({ length: 200 }, (_, i) => ({ id: i + 1, source: 'nws', started_at: new Date(Date.now() - (i + 1) * 15 * 60_000).toISOString(), fetched: 12, inserted: 1, error: null }));
  const seeded = () =>
    new FakeDb({
      holler_scan_runs: runs(),
      holler_bid_inbox: [{ id: 1, received_at: new Date().toISOString(), state: 'new', parse_status: 'unparsed', match_status: 'unmatched', matched_source: null }],
      holler_bid_inbox_events: [{ id: 1, at: new Date().toISOString(), kind: 'bad_signature' }],
    });

  it('switch on: the JSON carries the same data the e-mail prints', async () => {
    const res = await load({ HOLLER_BID_INBOX_ENABLED: '1' }, seeded());
    const body = await res.json();
    expect(body.bidInbox).toMatchObject({ status: 'ok', waiting: 1, unparsed: 1, unmatched: 1, webhookFailures24h: 1 });
    expect(body.bidInbox.lines[0]).toBe('bid inbox: 1 email waiting, 1 unparsed');
    const mail = sendEmail.mock.calls[0][0];
    for (const line of body.bidInbox.lines) expect(mail.text).toContain(line);
    expect(mail.subject).toMatch(/bid inbox needs attention/);
  });

  it('switch off: null in the JSON, no line in the e-mail, no read of the inbox tables', async () => {
    const db = seeded();
    const res = await load({ HOLLER_BID_INBOX_ENABLED: '' }, db);
    const body = await res.json();
    expect(body.bidInbox).toBeNull();
    expect(sendEmail.mock.calls[0][0].text).not.toContain('Bid inbox');
    expect(db.calls.filter((c) => c.startsWith('holler_bid_inbox'))).toEqual([]);
  });

  it('switch on but migration 0042 not run: the JSON and the e-mail say so', async () => {
    const db = seeded();
    db.failOn['holler_bid_inbox.select'] = 'relation "holler_bid_inbox" does not exist';
    const body = await (await load({ HOLLER_BID_INBOX_ENABLED: '1' }, db)).json();
    expect(body.bidInbox.status).toBe('error');
    expect(sendEmail.mock.calls[0][0].text).toContain('Is migration 0042 run?');
  });
});
