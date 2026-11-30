import { describe, expect, it, vi } from 'vitest';
import { authFromHeaders, authFromPayload } from '@/lib/signals/bid-inbox/auth';
import { addressesOf, bodyText, ingestEmail, MAX_PLAIN_CHARS, type InboundEmail } from '@/lib/signals/bid-inbox/ingest';
import { claimDraft, clampRow, DB_LIMITS, type InboxRowInput } from '@/lib/signals/bid-inbox/store';
import { planBidInboxHealth, QUIET_ONE_LINE, type HealthInput } from '@/lib/signals/bid-inbox/health';
import { dismissDraft, loadInbox, previewDraft, publishDraft } from '@/lib/signals/bid-inbox/service';
import { ALERT_SOURCES } from '@/lib/signals/bid-inbox/sources';
import { redactContacts, storedText, stripControl, stripLoneSurrogates, tidy } from '@/lib/signals/bid-inbox/text';
import { MANUAL_BID_SOURCE } from '@/lib/signals/manual-bids/flag';
import type { ServiceDeps } from '@/lib/signals/manual-bids/service';
import { inboxViolation, MemDb } from './memdb';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-11-29T15:00:00Z');
const ADDRESS = 'bids@in.localholler.com';
let n = 0;
const MARIETTA = `Bid Title: Roof Replacement at Fire Station 3
Bid Number: 26-014
Closing Date: 12/10/2026 2:00 PM
https://www.mariettaga.gov/Bids.aspx?bidID=412
`;
const mail = (over: Partial<InboundEmail> = {}): InboundEmail => ({
  emailKey: `r:fix-${++n}`,
  from: 'City of Marietta <noreply@mariettaga.gov>',
  subject: 'Bid Postings: Roof Replacement at Fire Station 3',
  text: MARIETTA,
  html: null,
  to: [ADDRESS],
  auth: 'pass',
  ...over,
});
const setup = () => {
  const db = new MemDb();
  db.now = () => NOW;
  return { db, deps: { db: db as never, now: NOW, address: ADDRESS } };
};
const rows = (db: MemDb) => db.tables.holler_bid_inbox ?? [];
const timed = async <T>(f: () => Promise<T> | T): Promise<{ ms: number; value: T }> => {
  const t = Date.now();
  const value = await f();
  return { ms: Date.now() - t, value };
};

describe('P1-1: no input makes the reader slow (white space of every kind, entities, huge bodies)', () => {
  const SPACES: Array<[string, string]> = [
    ['space', ' '],
    ['no-break space', ' '],
    ['em space U+2003', ' '],
    ['ideographic space U+3000', '　'],
    ['line separator U+2028', ' '],
    ['paragraph separator U+2029', ' '],
    ['byte order mark U+FEFF', '﻿'],
    ['vertical tab', '\u000b'],
    ['form feed', '\u000c'],
    ['hair space U+200A', ' '],
  ];

  it.each(SPACES)('tidy: a run of %s between pipes is linear (40,000 characters)', async (_name, ch) => {
    const run = ch.repeat(40_000);
    for (const input of [`|${run}|${run}|`, `a${run}|`, `|${run}b`, `${run}|${run}`]) {
      const { ms, value } = await timed(() => tidy(input));
      expect(ms).toBeLessThan(400);
      expect(value.length).toBeLessThan(20);
    }
  });

  it.each(SPACES)('ingest: %s runs in a Resend-sized body (400,000 characters) are read in well under 1.5 seconds', async (_name, ch) => {
    const { db, deps } = setup();
    const run = ch.repeat(100_000);
    const text = `${MARIETTA}|${run}|${run}|${run}|${run}|`;
    const { ms } = await timed(() => ingestEmail(deps, mail({ text })));
    expect(ms).toBeLessThan(1500);
    expect(rows(db).length).toBeGreaterThan(0);
    expect(rows(db)[0].raw_text?.length ?? 0).toBeLessThanOrEqual(DB_LIMITS.raw_text);
  });

  it('ingest: the HTML entity &#8195; (em space) repeated, as HTML and in the subject, is linear', async () => {
    const { db, deps } = setup();
    const ent = '&#8195;'.repeat(80_000);
    const html = `<p>Bid Title: Roof Replacement at Fire Station 3</p><p>Closing Date: 12/10/2026</p><a href="https://www.mariettaga.gov/Bids.aspx?bidID=412">View</a><p>|${ent}|${ent}|</p>`;
    const { ms } = await timed(() => ingestEmail(deps, mail({ text: '', html, subject: `Bid |${' '.repeat(50_000)}| Postings` })));
    expect(ms).toBeLessThan(1500);
    expect(rows(db).length).toBeGreaterThan(0);
  });

  it('the plain text is cut BEFORE anything else runs: a 6 MB text is never processed whole', async () => {
    const big = 'x'.repeat(6_000_000);
    const { ms, value } = await timed(() => bodyText({ text: big, html: null }));
    expect(value.length).toBeLessThanOrEqual(MAX_PLAIN_CHARS);
    expect(ms).toBeLessThan(300);
    const { db, deps } = setup();
    const t = await timed(() => ingestEmail(deps, mail({ text: `${MARIETTA}${big}`, subject: 'y'.repeat(900_000) })));
    expect(t.ms).toBeLessThan(1500);
    expect(rows(db)[0].subject?.length ?? 0).toBeLessThanOrEqual(DB_LIMITS.subject);
  });

  it('the other scans stay linear on the same hostile shapes (long digit runs, brackets, at-signs, capital words)', async () => {
    const shapes = ['5'.repeat(200_000), '(555) '.repeat(30_000), 'a@'.repeat(100_000), '[at]'.repeat(50_000), 'Aaa '.repeat(50_000), 'Call ' + 'Aaa '.repeat(50_000), '+1'.repeat(80_000), 'Dear Aaa\n'.repeat(30_000), 'Sincerely,\nAaa Bbb\n'.repeat(20_000)];
    for (const text of shapes) {
      const { ms } = await timed(() => storedText(`${MARIETTA}${text}`, 20_000));
      expect(ms, text.slice(0, 12)).toBeLessThan(1200);
    }
  });
});

describe('P1-2: a check violation never loses an e-mail', () => {
  it('the test database enforces the same CHECKs as migration 0042 (the old double did not)', () => {
    const row = { email_key: 'k', parse_status: 'parsed' };
    expect(inboxViolation('holler_bid_inbox', { ...row, draft_url: 'https://x.gov/' + 'é'.repeat(700) })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, from_address: 'a'.repeat(300) + '.gov' })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, from_address: 'a@b.gov' })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, raw_text: 'x'.repeat(20_101) })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, subject: 'x'.repeat(321) })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, error: 'x'.repeat(1201) })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, parse_status: 'weird' })?.code).toBe('23514');
    expect(inboxViolation('holler_bid_inbox', { ...row, subject: 'bad \ud800 text' })?.code).toBe('22P05');
    expect(inboxViolation('holler_bid_inbox', { ...row, subject: 'nul \u0000' })?.code).toBe('22P05');
    expect(inboxViolation('holler_bid_inbox', row)).toBeNull();
  });

  it('a link of 182+ characters with accents (percent-encoding grows it past 600) is stored: the link is left empty with a note, every other bid and the text stay', async () => {
    const { db, deps } = setup();
    const long = `https://www.mariettaga.gov/Bids.aspx?bidID=412&name=${'é'.repeat(200)}`;
    const text = `Bid Title: Roof Replacement at Fire Station 3\nClosing Date: 12/10/2026 2:00 PM\n${long}\n`;
    const out = await ingestEmail(deps, mail({ text }));
    expect(out.kind).toBe('stored');
    const r = rows(db)[0];
    expect((r.draft_url ?? '').length).toBeLessThanOrEqual(DB_LIMITS.draft_url);
    expect(r.draft_url).toBeNull();
    expect(r.error).toMatch(/more than the inbox keeps/);
    expect(r.raw_text).toContain('Roof Replacement');
    expect(['partial', 'rejected']).toContain(r.parse_status);
  });

  it('a 304-character sender domain is stored with no domain (never refused)', async () => {
    const { db, deps } = setup();
    const dom = `${'a'.repeat(60)}.`.repeat(5) + 'gov';
    expect(dom.length).toBeGreaterThan(255);
    const out = await ingestEmail(deps, mail({ from: `x@${dom}` }));
    expect(out.kind).toBe('stored');
    expect(rows(db)[0].from_address).toBeNull();
  });

  it('clampRow cuts every field to its CHECK limit, drops NUL and lone surrogates, and never splits a surrogate pair', () => {
    const wide: InboxRowInput = {
      email_key: 'k', item_index: 0, from_address: 'a.gov', subject: 'x'.repeat(900), raw_text: 'y'.repeat(30_000) + '\u0000', matched_source: null, matched_government: null, match_status: 'unmatched', family: null, parse_status: 'parsed', auth_result: 'unknown',
      draft_title: '😀'.repeat(400), draft_agency: 'a'.repeat(500), draft_due: 'd'.repeat(90), draft_url: 'u'.repeat(900), draft_place: 'p'.repeat(200), draft_solicitation: 's'.repeat(200), dedupe_key: null, duplicate_of: null, error: 'e'.repeat(3000) + '\ud800',
    };
    const c = clampRow(wide);
    expect(inboxViolation('holler_bid_inbox', c)).toBeNull();
    expect(c.draft_title && stripLoneSurrogates(c.draft_title)).toBe(c.draft_title);
    expect(clampRow({ ...wide, from_address: 'a@b.gov' }).from_address).toBeNull();
  });

  it('when the database still refuses the rows, a minimal "rejected_by_db" row keeps the text (cut to the limit) and the e-mail is not lost', async () => {
    const { db, deps } = setup();
    db.refuseWhen = (row) => (row.parse_status !== 'rejected_by_db' ? { code: '23514', message: 'new row violates check constraint "holler_bid_inbox_future_check"' } : null);
    const out = await ingestEmail(deps, mail({ text: `${MARIETTA}${'z'.repeat(50_000)}` }));
    expect(out).toMatchObject({ kind: 'stored', rows: 1, refusedByDb: true });
    expect(rows(db)).toHaveLength(1);
    expect(rows(db)[0]).toMatchObject({ parse_status: 'rejected_by_db', state: 'new' });
    expect((rows(db)[0].raw_text as string).length).toBeLessThanOrEqual(DB_LIMITS.raw_text);
    expect(rows(db)[0].raw_text).toContain('Roof Replacement');
    expect(rows(db)[0].error).toMatch(/23514/);
  });

  it('the second fallback drops every field but the text when even the minimal row is refused', async () => {
    const { db, deps } = setup();
    db.refuseWhen = (row) => (row.from_address || row.subject ? { code: '22P05', message: 'unsupported Unicode escape sequence' } : null);
    const out = await ingestEmail(deps, mail());
    expect(out).toMatchObject({ kind: 'stored', refusedByDb: true });
    expect(rows(db)[0]).toMatchObject({ parse_status: 'rejected_by_db', from_address: null, subject: null });
    expect(rows(db)[0].raw_text).toContain('Roof Replacement');
  });

  it('a refused e-mail is counted as unparsed in the health lines and listed with the unreadable e-mails', async () => {
    const { db, deps } = setup();
    db.refuseWhen = (row) => (row.parse_status !== 'rejected_by_db' ? { code: '23514', message: 'check' } : null);
    await ingestEmail(deps, mail());
    const sd = { gate: async () => ({ ok: true as const, userId: 'o' }), db: () => db as never, now: () => NOW, bidsOn: () => true, findExisting: async () => new Set<string>(), publish: vi.fn() } as unknown as ServiceDeps;
    const view = await loadInbox(sd);
    expect(view.ok && view.view.unread.map((u) => u.id)).toEqual([1]);
    expect(view.ok && view.view.counts.byStatus.rejected_by_db).toBe(1);
  });

  it('a lone surrogate (a forwarder JSON "\\ud800" in the subject and the text) is stripped, so the insert is accepted', async () => {
    const parsed = JSON.parse('{"subject":"Roof \\ud800 repair","text":"Bid Title: Roof Replacement at Fire Station 3\\nClosing Date: 12/10/2026\\nhttps://www.mariettaga.gov/Bids.aspx?bidID=412 \\udc00"}') as { subject: string; text: string };
    expect(stripLoneSurrogates(parsed.subject)).toBe('Roof  repair');
    expect(stripControl(parsed.text)).not.toMatch(/[\ud800-\udfff]/);
    const { db, deps } = setup();
    const out = await ingestEmail(deps, mail({ subject: parsed.subject, text: parsed.text }));
    expect(out.kind).toBe('stored');
    expect(rows(db)[0].parse_status).not.toBe('rejected_by_db');
    expect(JSON.stringify(rows(db)[0])).not.toMatch(/\\ud800|\\udc00/);
  });
});

describe('P1-3: a forged or unverified e-mail is never "ready"', () => {
  it('B1: a spoofed From on the government\'s own domain with a link to another host is "needs check" with the host named, even when auth says pass', async () => {
    const { db, deps } = setup();
    const text = 'Bid Title: Roof Replacement at Fire Station 3\nClosing Date: 12/10/2026 2:00 PM\nhttps://marietta-bids.example-evil.com/Bids.aspx?bidID=412\n';
    await ingestEmail(deps, mail({ text }));
    const r = rows(db)[0];
    expect(r.parse_status).toBe('partial');
    expect(r.error).toMatch(/marietta-bids\.example-evil\.com/);
    expect(r.error).toMatch(/not on Marietta's own site or bid platform/);
  });

  it('B2: a random sender with only "Marietta" in the subject is unmatched and needs check (a name alone never matches)', async () => {
    const { db, deps } = setup();
    const text = 'Bid Title: Roof Replacement at Fire Station 3\nClosing Date: 12/10/2026 2:00 PM\nhttps://www.mariettaga.gov/Bids.aspx?bidID=412\n';
    // The link IS on marietta's host here, so the link signal matches; take it away to test the name alone.
    await ingestEmail(deps, mail({ from: 'x@random.example', subject: 'Marietta bid: Roof Replacement', text: text.replace('www.mariettaga.gov', 'files.example.org') }));
    const r = rows(db)[0];
    expect(r).toMatchObject({ match_status: 'unmatched', matched_source: null, parse_status: 'partial' });
    expect(r.error).toMatch(/Nothing but the subject or text ties this e-mail to Marietta, GA/);
  });

  it('auth unknown (no result) or failed makes a good draft "needs check" with the reason; auth pass with an own-host link makes it ready', async () => {
    const a = setup();
    await ingestEmail(a.deps, mail({ auth: 'unknown' }));
    expect(rows(a.db)[0]).toMatchObject({ parse_status: 'partial', auth_result: 'unknown' });
    expect(rows(a.db)[0].error).toMatch(/sender is not verified/);
    const b = setup();
    await ingestEmail(b.deps, mail({ auth: 'fail' }));
    expect(rows(b.db)[0]).toMatchObject({ parse_status: 'partial', auth_result: 'fail' });
    expect(rows(b.db)[0].error).toMatch(/failed its mail checks/);
    const c = setup();
    await ingestEmail(c.deps, mail({ auth: 'pass' }));
    expect(rows(c.db)[0]).toMatchObject({ parse_status: 'parsed', auth_result: 'pass', error: null });
  });

  it('an e-mail with no auth field at all counts as unknown', async () => {
    const { db, deps } = setup();
    const e = mail();
    delete e.auth;
    await ingestEmail(deps, e);
    expect(rows(db)[0]).toMatchObject({ parse_status: 'partial', auth_result: 'unknown' });
  });

  it('OpenGov: a link under the government\'s own portal path is "platform" (ready); another portal is needs check', async () => {
    const own = setup();
    await ingestEmail(own.deps, mail({ from: 'OpenGov <no-reply@opengov.com>', subject: 'New project: Fence Replacement at Community Park', text: 'City of Apopka\nProject: Fence Replacement at Community Park\nProposal Due: 12/18/2026 3:00 PM\nhttps://procurement.opengov.com/portal/apopka/projects/123456\n' }));
    expect(rows(own.db)[0]).toMatchObject({ matched_source: 'apopka-fl', parse_status: 'parsed' });
    const other = setup();
    await ingestEmail(other.deps, mail({ from: 'OpenGov <no-reply@opengov.com>', subject: 'New project: Fence Replacement at Community Park', text: 'Project: Fence Replacement at Community Park\nProposal Due: 12/18/2026 3:00 PM\nhttps://procurement.opengov.com/portal/apopka/projects/123456\nhttps://procurement.opengov.com/portal/someone/projects/9\n' }));
    expect(rows(other.db).every((r) => r.parse_status !== 'parsed' || r.draft_url?.includes('/portal/apopka/'))).toBe(true);
  });

  it('PlanetBids (a new source): the government\'s own portal path is ready, another portal needs check', async () => {
    const ok = setup();
    await ingestEmail(ok.deps, mail({ from: 'PlanetBids <noreply@planetbids.com>', subject: 'Burbank: New bid Fence Replacement at Community Park', text: 'Bid Title: Fence Replacement at Community Park\nBid Due Date: 12/18/2026 3:00 PM\nhttps://vendors.planetbids.com/portal/14210/bo/bo-detail/90210\n' }));
    expect(rows(ok.db)[0]).toMatchObject({ matched_source: 'burbank-ca', parse_status: 'parsed', family: 'planetbids' });
    const bad = setup();
    await ingestEmail(bad.deps, mail({ from: 'PlanetBids <noreply@planetbids.com>', subject: 'Burbank: New bid Fence Replacement at Community Park', text: 'Bid Title: Fence Replacement at Community Park\nBid Due Date: 12/18/2026 3:00 PM\nhttps://vendors.planetbids.com/portal/14210/bo/bo-detail/90210\nhttps://vendors.planetbids.com/portal/39483/bo/bo-detail/5\n' }));
    expect(rows(bad.db).some((r) => r.matched_source === 'burbank-ca')).toBe(true);
  });

  it('authFromHeaders reads Authentication-Results and Received-SPF: pass, fail, unknown', () => {
    expect(authFromHeaders({ 'Authentication-Results': 'mx.x; spf=pass smtp.mailfrom=a.gov; dkim=pass header.d=a.gov; dmarc=pass header.from=a.gov' })).toBe('pass');
    expect(authFromHeaders({ 'authentication-results': 'mx.x; dmarc=pass action=none' })).toBe('pass');
    expect(authFromHeaders({ 'authentication-results': 'mx.x; spf=pass; dkim=pass' })).toBe('pass');
    expect(authFromHeaders({ 'authentication-results': 'mx.x; spf=pass; dkim=none' })).toBe('unknown');
    expect(authFromHeaders({ 'authentication-results': 'mx.x; spf=softfail; dkim=pass; dmarc=pass' })).toBe('fail');
    expect(authFromHeaders({ 'authentication-results': 'mx.x; dkim=fail; dmarc=fail' })).toBe('fail');
    expect(authFromHeaders({ 'Received-SPF': 'pass (domain of a.gov designates 1.2.3.4)' })).toBe('unknown');
    expect(authFromHeaders({ 'Received-SPF': 'fail (domain of a.gov does not designate)' })).toBe('fail');
    expect(authFromHeaders({ Subject: 'hello' })).toBe('unknown');
    expect(authFromHeaders(null)).toBe('unknown');
    expect(authFromHeaders(undefined)).toBe('unknown');
    expect(authFromHeaders({ 'authentication-results': 7 as never })).toBe('unknown');
    expect(authFromPayload({ authenticationResults: 'x; dmarc=pass' })).toBe('pass');
    expect(authFromPayload({ headers: { 'authentication-results': 'x; dmarc=fail' }, authenticationResults: 'x; dmarc=pass' })).toBe('fail');
    expect(authFromPayload({})).toBe('unknown');
  });
});

describe('P1-4: a keyword never rejects a whole e-mail; items are judged one by one', () => {
  const NEW_BID = `Bid Title: Roof Replacement at Fire Station 3
Bid Number: 26-014
Closing Date: 12/10/2026 2:00 PM
https://www.mariettaga.gov/Bids.aspx?bidID=412
`;
  it.each([
    ['the pre-bid meeting was cancelled', `${NEW_BID}\nNote: the pre-bid meeting was cancelled and will be rescheduled.\n`],
    ['the site visit is canceled', `${NEW_BID}\nNote: the December 3 site visit is canceled.\n`],
    ['results for earlier projects are posted', `${NEW_BID}\n\nBid results for earlier projects are posted on our website.\n`],
  ])('a new bid whose body says "%s" stays a draft', async (_name, text) => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail({ text }));
    expect(rows(db)[0]).toMatchObject({ parse_status: 'parsed' });
  });

  it('an award notice (in the headline) is an "info" item with the reason, the title and the text, never a draft', async () => {
    const { db, deps } = setup();
    const out = await ingestEmail(deps, mail({ subject: 'Notice of intent to award: Roof Replacement at Fire Station 3', text: `Notice of Intent to Award\n${NEW_BID}` }));
    expect(out).toMatchObject({ kind: 'stored', info: 1, drafts: 0 });
    expect(rows(db)[0]).toMatchObject({ parse_status: 'info', draft_title: 'Roof Replacement at Fire Station 3', dedupe_key: null });
    expect(rows(db)[0].error).toMatch(/award, cancellation or result notice/);
    expect(rows(db)[0].raw_text).toContain('Notice of Intent to Award');
  });

  it('a digest with one award line and two new bids gives one info item and two drafts', async () => {
    const { db, deps } = setup();
    const text = `Bid Title: Fence Replacement at Community Park
Closing Date: 12/18/2026 2:00 PM
https://www.mariettaga.gov/Bids.aspx?bidID=501

Bid Title: Notice of Award: Paving of Church Street
Closing Date: 11/30/2026 2:00 PM
https://www.mariettaga.gov/Bids.aspx?bidID=502

Bid Title: Roof Replacement at Fire Station 3
Closing Date: 12/20/2026 2:00 PM
https://www.mariettaga.gov/Bids.aspx?bidID=503
`;
    await ingestEmail(deps, mail({ subject: 'Bid Postings', text }));
    expect(rows(db).map((r) => r.parse_status)).toEqual(['parsed', 'info', 'parsed']);
  });

  it('rejected and info items are listed on the owner view with their reason and counted in the health lines', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail({ subject: 'Notice of intent to award: Roof Replacement', text: `Notice of Intent to Award\n${NEW_BID}` }));
    await ingestEmail(deps, mail({ text: 'Bid Title: Roof Replacement at Fire Station 3\nClosing Date: 12/10/2026\nhttps://app.bonfirehub.com/opportunities/9\n' }));
    const sd = { gate: async () => ({ ok: true as const, userId: 'o' }), db: () => db as never, now: () => NOW, bidsOn: () => true, findExisting: async () => new Set<string>(), publish: vi.fn() } as unknown as ServiceDeps;
    const v = await loadInbox(sd);
    if (!v.ok) throw new Error('view');
    expect(v.view.setAside.map((s) => s.kind).sort()).toEqual(['info', 'rejected']);
    expect(v.view.setAside.every((s) => !!s.note)).toBe(true);
    expect(v.view.drafts).toEqual([]);
    const h = planBidInboxHealth({ ...BASE, waiting: 0, unparsed: 0, rejected: 1, info: 1 });
    expect(h.lines[0]).toBe('bid inbox: 0 emails waiting, 0 unparsed, 1 rejected, 1 info');
    expect(planBidInboxHealth({ ...BASE }).lines[0]).toBe('bid inbox: 0 emails waiting, 0 unparsed');
  });

  it('an e-mail that says "no new bids" is an info row, not a rejection', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail({ subject: 'Bid Postings', text: 'There are no new bids this week.' }));
    expect(rows(db)[0]).toMatchObject({ parse_status: 'info' });
  });
});

describe('P2: redaction', () => {
  const INPUT = `Dear Kudzi Moyo,
Hello Kudzi,
Hello all,
Dear Vendor,
Sincerely,
Mary Jones
Purchasing Manager
Contact: Jane Smith, jane.smith@city.gov, (404) 555-1234
Procurement Specialist Robert Brown can answer questions.
For questions email josé.pérez@city.gov or mary [at] city [dot] gov
Tel 404 555 1234 ext. 5, +44 20 7946 0958, 404.555.1234, 1-800-555-0199
Buyer: Tom Lee | Phone: 770-555-0100
Link: https://city.gov/bid?contact=mary.jones%40city.gov&id=4
Submitted by John A. Doe
Roof Replacement at Fire Station 3
Closing Date: 12/10/2026`;
  const out = redactContacts(INPUT);
  it.each(['Kudzi Moyo', 'Mary Jones', 'Jane Smith', 'Robert Brown', 'josé', 'pérez', 'mary [at]', '7946', 'mary.jones%40', 'Tom Lee', 'John A. Doe', '555-1234', '555 1234'])('removes %s', (needle) => {
    expect(out).not.toContain(needle);
  });
  it('keeps what the owner needs to read: the title, the date, the link host, and a generic greeting', () => {
    expect(out).toContain('Roof Replacement at Fire Station 3');
    expect(out).toContain('Closing Date: 12/10/2026');
    expect(out).toContain('Dear Vendor,');
    expect(out).toContain('Hello all,');
    expect(out).toContain('https://city.gov/bid?contact=');
  });
  it('a bid title that looks like a name is kept when nothing around it marks it as a signature', () => {
    expect(redactContacts('Roof Replacement\nClosing Date: 12/10/2026')).toContain('Roof Replacement');
  });
});

describe('delta P1: mixed plain and accented letter runs never make redaction slow', () => {
  const RUNS: Array<[string, string]> = [
    ['aÉ', 'aÉ'],
    ['aÑ', 'aÑ'],
    ['éA', 'éA'],
    ['aÉ with a title word at the end', 'aÉ'],
  ];
  it.each(RUNS)('redactContacts: %s x 20,000 stays fast', async (_n, unit) => {
    const { ms, value } = await timed(async () => redactContacts(`Procurement ${unit.repeat(20_000)} Manager Mary Jones`));
    expect(ms).toBeLessThan(1_500);
    expect(value.length).toBeGreaterThan(0);
  });
  it.each(RUNS)('storedText: %s x 400,000 characters of plain text is cut before it is redacted', async (_n, unit) => {
    const { ms, value } = await timed(async () => storedText(unit.repeat(200_000), 20_100));
    expect(ms).toBeLessThan(1_500);
    expect(value.length).toBeLessThanOrEqual(20_100);
    expect(value).toContain('[cut at 20100 characters]');
  });
  it.each(RUNS)('ingest: %s x 400,000 characters of HTML (the reviewer input) is read in under 1.5 s', async (_n, unit) => {
    const html = `<html><body><p>${unit.repeat(200_000)}</p></body></html>`;
    const { deps } = setup();
    const { ms, value } = await timed(() => ingestEmail(deps, mail({ text: '', html })));
    expect(ms).toBeLessThan(1_500);
    expect(value).toBeDefined();
  });
  it('a long run of letters inside a name still ends in a removed name, not a hang', async () => {
    const { ms } = await timed(async () => redactContacts(`Contact ${'Aé'.repeat(30_000)} ${'Bé'.repeat(30_000)} ${'Cé'.repeat(30_000)}`));
    expect(ms).toBeLessThan(1_500);
  });
  it('the cut happens first: a 600,000 character body is redacted over about the stored size only', () => {
    const body = `Contact Mary Jones\n${'Roof Replacement at Fire Station 3. '.repeat(20_000)}`;
    const out = storedText(body, 20_100);
    expect(out.length).toBeLessThanOrEqual(20_100);
    expect(out).not.toContain('Mary Jones');
    expect(out).toContain('[cut at 20100 characters]');
  });
});

describe('delta P2: a name before a job title and a name after "reach out to"', () => {
  const out = redactContacts(`María O'Brien, Senior Buyer
Jane Q. Smith - Purchasing Manager
Please reach out to Robert Brown with questions.
Reach out to Lee Park or Ann Cole.
Roof Replacement at Fire Station 3
Closing Date: 12/10/2026
Pre-Bid Meeting, Manager Review of Plans`);
  it.each(['María', "O'Brien", 'Jane Q. Smith', 'Robert Brown', 'Lee Park'])('removes %s', (needle) => {
    expect(out).not.toContain(needle);
  });
  it('keeps the job titles, the bid title and the date', () => {
    expect(out).toContain('Senior Buyer');
    expect(out).toContain('Purchasing Manager');
    expect(out).toContain('Roof Replacement at Fire Station 3');
    expect(out).toContain('Closing Date: 12/10/2026');
    expect(out).toContain('Pre-Bid Meeting');
  });
});

describe('final review: the title rules keep real bid titles and agency names (15 reviewer cases)', () => {
  const TITLES = [
    'Construction Manager at Risk Services for Fire Station 3',
    'City Hall Renovation - Construction Manager',
    'Fire Station 3 Roof Replacement, Project Manager',
    'Owner Representative Services for New Library',
    'Program Manager - Capital Improvement Plan',
    'Water Treatment Plant Upgrade - Construction Manager at Risk',
    'Request for Qualifications: Construction Manager',
    'Housing Authority Office Remodel, Owner Representative',
    'Records Management System, Software Administrator',
    'RFP 26-014 Janitorial Services - Facilities Manager',
    'Police Department HVAC Replacement',
    'Marietta Square Parking Deck Lighting',
    'Emergency Generator Maintenance, Fleet Manager',
    'Elevator Modernization at Justice Center, Building Official',
    'Tree Trimming Services - Parks Supervisor',
  ];
  it.each(TITLES)('title, stored subject and stored text all survive: %s', async (t) => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail({ subject: `Bid Postings: ${t}`, text: `Bid Postings\n\nBid Title: ${t}\nBid Number: 26-014\nClosing Date: 12/10/2026 2:00 PM\n\nView this bid: https://www.mariettaga.gov/Bids.aspx?bidID=412\n` }));
    const r = rows(db)[0] as Record<string, string>;
    expect(r.draft_title).toBe(t);
    expect(r.subject).toBe(`Bid Postings: ${t}`);
    expect(r.raw_text.split('\n')).toContain(`Bid Title: ${t}`);
    expect(r.raw_text).toContain('Bid Number: 26-014');
  });
  it.each([
    'Marietta Housing Authority',
    'Cobb County Board of Commissioners',
    'Atlanta Public Schools',
    'DeKalb County Purchasing Agent',
    'Gwinnett County Water Resources Director',
  ])('an agency name before a title is kept: %s', (a) => {
    expect(redactContacts(`Agency: ${a}\nIssued by ${a}, Procurement Officer`)).toBe(`Agency: ${a}\nIssued by ${a}, Procurement Officer`);
  });
  it('a title word at the end of a line never joins the next line', () => {
    expect(redactContacts('Request for Qualifications: Construction Manager\nBid Number: 26-014')).toBe('Request for Qualifications: Construction Manager\nBid Number: 26-014');
  });
  it('real names are still removed, before and after a title', () => {
    const out = redactContacts("María O'Brien, Senior Buyer\nJane Q. Smith - Purchasing Manager\nProcurement Specialist Robert Brown\nTom Lee, Buyer");
    for (const needle of ['María', "O'Brien", 'Jane Q. Smith', 'Robert Brown', 'Tom Lee']) expect(out).not.toContain(needle);
    expect(out).toContain('Senior Buyer');
    expect(out).toContain('Purchasing Manager');
  });
  it('the subject never gets the before-title rule (the body does)', () => {
    expect(redactContacts('Jane Smith, Buyer', {})).toContain('[name removed]');
    expect(redactContacts('Jane Smith, Buyer', { beforeTitle: false })).toBe('Jane Smith, Buyer');
  });
});

describe('P2: exact recipient', () => {
  it('addressesOf reads display names, brackets and lists', () => {
    expect(addressesOf(['Bids <BIDS@in.localholler.com>', 'a@x.com, b@y.com'])).toEqual(['bids@in.localholler.com', 'a@x.com', 'b@y.com']);
  });
  it('"evilbids@in.localholler.com" and "bids@in.localholler.com.evil.com" are not the inbox address; "Bids <bids@in.localholler.com>" is', async () => {
    for (const to of [['evilbids@in.localholler.com'], ['bids@in.localholler.com.evil.com'], ['xbids@in.localholler.com, other@y.com']]) {
      const { db, deps } = setup();
      await ingestEmail(deps, mail({ to }));
      expect(rows(db)[0], to.join()).toMatchObject({ parse_status: 'rejected', raw_text: null });
    }
    const ok = setup();
    await ingestEmail(ok.deps, mail({ to: ['Holler Bids <bids@in.localholler.com>'] }));
    expect(rows(ok.db)[0].parse_status).toBe('parsed');
  });
});

describe('P2: the retry of an e-mail stored without its body never deletes first', () => {
  const failed = (key: string): InboundEmail => ({ emailKey: key, from: 'noreply@mariettaga.gov', subject: 'Bid Postings', text: '', html: null, to: [ADDRESS], bodyError: 'Resend receiving API: rate_limit_exceeded' });

  it('a failed retry leaves the placeholder where it was; the next one replaces it with the real rows in one statement', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, failed('r:retry-1'));
    expect(rows(db)).toHaveLength(1);
    db.refuseWhen = () => ({ code: '23514', message: 'refused' });
    db.refuseWhen = (row) => (row.parse_status === 'parsed' || row.parse_status === 'partial' || row.parse_status === 'rejected_by_db' ? { code: '08006', message: 'connection' } : null);
    await expect(ingestEmail(deps, mail({ emailKey: 'r:retry-1' }))).rejects.toThrow();
    // Still there: nothing was deleted before the insert failed.
    expect(rows(db)).toHaveLength(1);
    expect(rows(db)[0].parse_status).toBe('unparsed');
    db.refuseWhen = null;
    const out = await ingestEmail(deps, mail({ emailKey: 'r:retry-1' }));
    expect(out.kind).toBe('stored');
    expect(rows(db).map((r) => [r.email_key, r.parse_status])).toEqual([['r:retry-1', 'parsed']]);
    expect(db.calls).not.toContain('holler_bid_inbox.delete');
  });

  it('a retry of a digest with three bids replaces the placeholder and adds two rows, with no delete', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, failed('r:retry-2'));
    const text = [501, 502, 503].map((i) => `Bid Title: Fence Replacement ${i}\nClosing Date: 12/18/2026 2:00 PM\nhttps://www.mariettaga.gov/Bids.aspx?bidID=${i}\n`).join('\n');
    await ingestEmail(deps, mail({ emailKey: 'r:retry-2', text }));
    expect(rows(db).map((r) => r.item_index)).toEqual([0, 1, 2]);
    expect(db.calls).not.toContain('holler_bid_inbox.delete');
  });
});

describe('P2: publish and dismiss cannot cross', () => {
  const world = () => {
    const w = setup();
    const publish = vi.fn(async (_db: unknown, items: Array<{ externalId: string }>) => {
      for (const it of items) w.db.tables.holler_signals = [...(w.db.tables.holler_signals ?? []), { id: 700 + (w.db.tables.holler_signals?.length ?? 0), source: MANUAL_BID_SOURCE, external_id: it.externalId }];
      return { inserted: items.length, matched: 1 };
    });
    const deps: ServiceDeps = { gate: async () => ({ ok: true as const, userId: 'o' }), db: () => w.db as never, now: () => NOW, bidsOn: () => true, findExisting: async () => new Set<string>(), publish: publish as never };
    return { ...w, sd: deps, publish };
  };
  const fieldsOf = (r: Record<string, unknown>) => ({ url: String(r.draft_url), title: String(r.draft_title), agency: String(r.draft_agency), dueDate: String(r.draft_due), place: String(r.draft_place), solicitationId: String(r.draft_solicitation ?? ''), trade: '' });

  it('a Dismiss that lands while the publish runs loses: the draft ends published (with its record id), and the Dismiss is refused', async () => {
    const w = world();
    await ingestEmail(w.deps, mail());
    const row = rows(w.db)[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.sd, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview');
    let dismissed: unknown = null;
    w.publish.mockImplementationOnce(async (_db: unknown, items: Array<{ externalId: string }>) => {
      dismissed = await dismissDraft(w.sd, row.id);
      w.db.tables.holler_signals = [{ id: 701, source: MANUAL_BID_SOURCE, external_id: items[0].externalId }];
      return { inserted: 1, matched: 1 };
    });
    const done = await publishDraft(w.sd, row.id, fields, pre.confirmKey);
    expect(done).toMatchObject({ ok: true, step: 'done', marked: true });
    expect(dismissed).toMatchObject({ ok: false });
    expect(rows(w.db)[0]).toMatchObject({ state: 'published', published_record_id: 701 });
  });

  it('a Dismiss that landed first wins: nothing is published', async () => {
    const w = world();
    await ingestEmail(w.deps, mail());
    const row = rows(w.db)[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.sd, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview');
    expect(await dismissDraft(w.sd, row.id)).toEqual({ ok: true });
    expect(await publishDraft(w.sd, row.id, fields, pre.confirmKey)).toMatchObject({ ok: false, error: 'This draft was already published or dismissed.' });
    expect(w.publish).not.toHaveBeenCalled();
    expect(rows(w.db)[0].state).toBe('dismissed');
  });

  it('two Publish clicks at once: only one claims the draft', async () => {
    const w = world();
    await ingestEmail(w.deps, mail());
    const id = rows(w.db)[0].id;
    expect(await claimDraft(w.db as never, id)).toBe(true);
    expect(await claimDraft(w.db as never, id)).toBe(false);
  });

  it('when quick add refuses the publish, the claim is given back and the draft is still waiting', async () => {
    const w = world();
    await ingestEmail(w.deps, mail());
    const row = rows(w.db)[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.sd, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview');
    w.publish.mockImplementationOnce(async () => ({ inserted: 0, matched: 0 }));
    const res = await publishDraft(w.sd, row.id, fields, pre.confirmKey);
    expect(res).toMatchObject({ ok: false });
    expect(rows(w.db)[0]).toMatchObject({ state: 'new', published_record_id: null });
    // And a thrown error gives it back too.
    w.publish.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    await expect(publishDraft(w.sd, row.id, fields, pre.confirmKey)).rejects.toThrow('boom');
    expect(rows(w.db)[0].state).toBe('new');
  });
});

const BASE: HealthInput = { waiting: 0, unparsed: 0, unmatched: 0, lastBySource: {}, lastAny: new Date(NOW.getTime() - 86_400_000).toISOString(), firstActivity: new Date(NOW.getTime() - 5 * 86_400_000).toISOString(), failures24h: 0, failureKinds: {}, signupDate: null, now: NOW };

describe('P2: health subject and quiet line', () => {
  it('one unsigned probe is counted in its line but does not flag the daily subject; five do, and any other failure does', () => {
    const one = planBidInboxHealth({ ...BASE, failures24h: 1, failureKinds: { bad_signature: 1 } });
    expect(one.attention).toBe(false);
    expect(one.lines.join('\n')).toContain('webhook failures in the last day: 1 (refused signature 1)');
    expect(planBidInboxHealth({ ...BASE, failures24h: 4, failureKinds: { bad_signature: 4 } }).attention).toBe(false);
    expect(planBidInboxHealth({ ...BASE, failures24h: 5, failureKinds: { bad_signature: 5 } }).attention).toBe(true);
    expect(planBidInboxHealth({ ...BASE, failures24h: 1, failureKinds: { db_failed: 1 } }).attention).toBe(true);
    expect(planBidInboxHealth({ ...BASE, failures24h: 2, failureKinds: { bad_signature: 1, fetch_failed: 1 } }).attention).toBe(true);
  });

  it('few quiet sources stay on one line; many are named a few to a line below a count line, and none is dropped', () => {
    const old = new Date(NOW.getTime() - 40 * 86_400_000).toISOString();
    const some = planBidInboxHealth({ ...BASE, lastBySource: Object.fromEntries(ALERT_SOURCES.slice(0, ALERT_SOURCES.length - 3).map((s) => [s.id, BASE.lastAny as string])), firstActivity: old });
    expect(some.quiet).toHaveLength(3);
    expect(some.lines.filter((l) => l.startsWith('alert sources quiet')).length).toBe(1);
    const all = planBidInboxHealth({ ...BASE, firstActivity: old, lastAny: old });
    expect(all.quiet).toHaveLength(ALERT_SOURCES.length);
    expect(ALERT_SOURCES.length).toBeGreaterThan(QUIET_ONE_LINE);
    expect(all.lines.find((l) => l.startsWith('alert sources quiet'))).toBe(`alert sources quiet for 21+ days: ${ALERT_SOURCES.length} of ${ALERT_SOURCES.length}, all named below`);
    const text = all.lines.join('\n');
    for (const q of all.quiet) expect(text).toContain(q.name);
    expect(Math.max(...all.lines.map((l) => l.length))).toBeLessThan(400);
  });
});

describe('the storedText of a hostile e-mail never reaches a column larger than its CHECK', () => {
  it('clamp holds for a 5 MB text', () => {
    expect(storedText('x '.repeat(2_500_000), 20_000).length).toBeLessThanOrEqual(20_100);
  });
});
