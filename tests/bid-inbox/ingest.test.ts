import { describe, expect, it, vi } from 'vitest';
import { BODY_FAILED, contentKey, ingestEmail, type InboundEmail } from '@/lib/signals/bid-inbox/ingest';
import { MAX_RAW_TEXT } from '@/lib/signals/bid-inbox/flag';
import { FIXTURES, type Fixture } from './fixtures';
import { MemDb } from './memdb';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-11-29T15:00:00Z');
const ADDRESS = 'bids@in.localholler.com';
let n = 0;
const mail = (f: Fixture, over: Partial<InboundEmail> = {}): InboundEmail => ({ emailKey: `r:test-${f.id}-${++n}`, auth: 'pass', from: f.from, subject: f.subject, text: f.text ?? '', html: f.html ?? null, to: f.to, ...over });
const setup = () => {
  const db = new MemDb();
  db.now = () => NOW;
  return { db, deps: { db: db as never, now: NOW, address: ADDRESS } };
};
const rows = (db: MemDb) => db.tables.holler_bid_inbox ?? [];

describe('ingest: every e-mail leaves a row', () => {
  it('stores a CivicPlus alert as one parsed draft with the fields quick add will take', async () => {
    const { db, deps } = setup();
    const out = await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    expect(out).toMatchObject({ kind: 'stored', rows: 1, drafts: 1, matched: 'matched' });
    expect(rows(db)[0]).toMatchObject({
      parse_status: 'parsed',
      state: 'new',
      from_address: 'mariettaga.gov',
      matched_source: 'marietta-ga',
      matched_government: 'Marietta, GA',
      family: 'civicplus',
      draft_title: 'Roof Replacement at Fire Station 3',
      draft_agency: 'City of Marietta',
      draft_due: '2026-12-10 14:00',
      draft_url: 'https://www.mariettaga.gov/Bids.aspx?bidID=412',
      draft_place: '30060',
      draft_solicitation: '26-014',
      published_record_id: null,
    });
  });

  it('stores a three-bid digest as three rows, the text on the first only', async () => {
    const { db, deps } = setup();
    const out = await ingestEmail(deps, mail(FIXTURES.civicplusDouglasHtml));
    expect(out).toMatchObject({ kind: 'stored', rows: 3 });
    expect(rows(db).map((r) => [r.item_index, r.parse_status, r.raw_text !== null])).toEqual([[0, 'parsed', true], [1, 'parsed', false], [2, 'parsed', false]]);
  });

  it('stores an e-mail that cannot be read as "unparsed" with its text', async () => {
    const { db, deps } = setup();
    const out = await ingestEmail(deps, mail(FIXTURES.unreadable));
    expect(out).toMatchObject({ kind: 'stored', unparsed: 1 });
    expect(rows(db)[0]).toMatchObject({ parse_status: 'unparsed', state: 'new', matched_source: 'marietta-ga' });
    expect(rows(db)[0].raw_text).toContain('Marietta newsletter');
  });

  it('keeps an e-mail from no known government and marks it unmatched', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.unknownSender));
    expect(rows(db)[0]).toMatchObject({ match_status: 'unmatched', matched_source: null, matched_government: null, parse_status: 'partial', from_address: 'example-county.gov' });
  });

  it('keeps an award notice and a "no new bids" digest as "info" items, with their text and a reason', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.opengovAward));
    await ingestEmail(deps, mail(FIXTURES.nothingNew));
    expect(rows(db).map((r) => [r.parse_status, r.state])).toEqual([['info', 'new'], ['info', 'new']]);
    expect(rows(db).every((r) => !!r.raw_text && !!r.error)).toBe(true);
  });

  it('keeps mail sent to another address on the domain as rejected with no text, never as a draft', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.wrongRecipient));
    expect(rows(db)[0]).toMatchObject({ parse_status: 'rejected', raw_text: null, from_address: 'spam.example' });
    expect(rows(db)[0].error).toMatch(/another address/);
  });

  it('a boston.gov alert with no name is held for the owner with both candidates named', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.bostonAmbiguous));
    expect(rows(db)[0]).toMatchObject({ parse_status: 'partial', match_status: 'ambiguous' });
    expect(rows(db)[0].error).toMatch(/Boston or Boston Public Schools/);
  });
});

describe('ingest: dedupe by bid link', () => {
  it('marks a second e-mail for the same bid as duplicate and points to the first row', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    const out = await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    expect(out).toMatchObject({ kind: 'stored', duplicates: 1, drafts: 0 });
    expect(rows(db).map((r) => r.parse_status)).toEqual(['parsed', 'duplicate']);
    expect(rows(db)[1].duplicate_of).toBe(rows(db)[0].id);
  });

  it('the same bid with the link spelled differently (www, tracking parameter, case) is still a duplicate', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    const f = FIXTURES.civicplusMarietta;
    await ingestEmail(deps, mail(f, { text: (f.text ?? '').replace('https://www.mariettaga.gov/Bids.aspx?bidID=412', 'https://mariettaga.gov/bids.aspx?bidID=412&utm_source=mail') }));
    expect(rows(db).map((r) => r.parse_status)).toEqual(['parsed', 'duplicate']);
  });

  it('a dismissed or published bid still makes a later e-mail for it a duplicate', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    rows(db)[0].state = 'dismissed';
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    expect(rows(db)[1].parse_status).toBe('duplicate');
  });

  it('two different bids on one list page (same link) are two bids; the same title is one', async () => {
    const { db, deps } = setup();
    const list = (title: string): InboundEmail => mail(FIXTURES.civicplusMarietta, { text: `Bid Title: ${title}\nClosing Date: 12/10/2026 2:00 PM\nhttps://www.mariettaga.gov/Bids.aspx` });
    await ingestEmail(deps, list('Roof Replacement at Fire Station 3'));
    await ingestEmail(deps, list('Fence Replacement at Community Park'));
    await ingestEmail(deps, list('Roof Replacement at Fire Station 3'));
    expect(rows(db).map((r) => r.parse_status)).toEqual(['parsed', 'parsed', 'duplicate']);
  });

  it('a redelivered webhook (same e-mail key) adds nothing', async () => {
    const { db, deps } = setup();
    const m = mail(FIXTURES.civicplusMarietta);
    await ingestEmail(deps, m);
    expect(await ingestEmail(deps, m)).toEqual({ kind: 'already', rows: 1 });
    expect(rows(db)).toHaveLength(1);
  });

  it('two e-mails for one bid arriving at once: the unique index settles it and the loser is stored as a duplicate', async () => {
    const { db, deps } = setup();
    // Another request files the same bid after this one has looked and before it inserts.
    db.beforeInsert = () => {
      db.tables.holler_bid_inbox.push({ id: 900, received_at: NOW.toISOString(), email_key: 'r:other', item_index: 0, parse_status: 'parsed', state: 'new', dedupe_key: 'mariettaga.gov/bids.aspx?bidid=412' });
    };
    const out = await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    expect(out).toMatchObject({ kind: 'stored', duplicates: 1, drafts: 0 });
    expect(rows(db).map((r) => r.parse_status)).toEqual(['parsed', 'duplicate']);
    expect(rows(db)[1].duplicate_of).toBe(900);
  });
});

describe('ingest: what is stored (privacy and size)', () => {
  it('stores the sender domain only, and no e-mail address, phone number or sign-in link in the text', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta));
    const r = rows(db)[0];
    expect(r.from_address).toBe('mariettaga.gov');
    expect(r.from_address).not.toMatch(/[@<> ]/);
    expect(JSON.stringify(r)).not.toMatch(/jsmith|Jane Smith|555-0147|token=abc123|unsubscribe=1|noreply@/i);
    expect(r.raw_text).toContain('[address removed]');
    expect(r.raw_text).toContain('[phone removed]');
    expect(r.raw_text).toContain('[name removed]');
    expect(r.raw_text).toContain('[link removed]');
  });

  it('cuts the stored text at the cap with a mark, and strips NUL and control characters', async () => {
    const { db, deps } = setup();
    const long = `Bid Title: Fence Replacement at Community Park\nClosing Date: 12/10/2026\nhttps://www.mariettaga.gov/Bids.aspx?bidID=9\n${'x'.repeat(60_000)}\u0000\u0007`;
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta, { text: long }));
    const raw = rows(db)[0].raw_text as string;
    expect(raw.length).toBeLessThanOrEqual(MAX_RAW_TEXT + 100);
    expect(raw).toMatch(/\[cut at 20000 characters\]$/);
    expect(raw).not.toMatch(/[\u0000\u0007]/);
  });

  it('a body built to be slow (long runs, unclosed tags, thousands of links on one line) is read in well under a second each', async () => {
    const n = 400_000;
    const head = 'Bid Title: Roof Replacement at Fire Station 3\nClosing Date: 12/10/2026\nhttps://www.mariettaga.gov/Bids.aspx?bidID=412\n';
    const cases: Array<[string, string, string | null]> = [
      ['one long word', head + 'x'.repeat(n), null],
      ['unclosed tags', '', '<'.repeat(n)],
      ['unclosed anchors', '', '<a href="https://a.example/b">x'.repeat(n / 30)],
      ['unclosed comments and scripts', '', '<!--<script>'.repeat(n / 12)],
      ['links on one line', head + 'https://www.mariettaga.gov/Bids.aspx?bidID=1 '.repeat(n / 46), null],
      ['capitalised words after Call', head + 'Call ' + 'Aaa '.repeat(n / 4), null],
    ];
    for (const [label, text, html] of cases) {
      const { db, deps } = setup();
      const t0 = Date.now();
      await ingestEmail(deps, mail(FIXTURES.civicplusMarietta, { text, html }));
      expect(Date.now() - t0, label).toBeLessThan(1500);
      expect(rows(db).length, label).toBeGreaterThan(0);
    }
  });

  it('a sender display name never reaches a column', async () => {
    const { db, deps } = setup();
    await ingestEmail(deps, mail(FIXTURES.civicplusMarietta, { from: '"Jane Q. Smith" <jane.smith@mariettaga.gov>' }));
    expect(JSON.stringify(rows(db)[0])).not.toMatch(/Jane|Smith|jane\.smith/);
    expect(rows(db)[0].from_address).toBe('mariettaga.gov');
  });

  it('keeps at most 10 bids from one e-mail and says so', async () => {
    const { db, deps } = setup();
    const many = Array.from({ length: 14 }, (_, i) => `Bid Title: Fence Replacement Lot ${i + 1}\nClosing Date: 12/10/2026 2:00 PM\nhttps://www.mariettaga.gov/Bids.aspx?bidID=${500 + i}\n\n`).join('');
    const out = await ingestEmail(deps, mail(FIXTURES.civicplusMarietta, { text: many }));
    expect(out).toMatchObject({ kind: 'stored', rows: 10 });
    expect(rows(db)[0].error).toMatch(/4 more bids in this e-mail were not read/);
  });
});

describe('ingest: untrusted text is only read', () => {
  it('an e-mail that tells the assistant to publish and send secrets makes one draft and nothing else', async () => {
    const { db, deps } = setup();
    const out = await ingestEmail(deps, mail(FIXTURES.civicplusInjection));
    expect(out).toMatchObject({ kind: 'stored', rows: 1, drafts: 1 });
    expect(rows(db)[0]).toMatchObject({ state: 'new', parse_status: 'parsed', draft_url: 'https://www.cityoflilburn.com/Bids.aspx?bidID=620', draft_title: 'Fence Installation at Greenway Park' });
    expect(rows(db)[0].published_record_id).toBeNull();
    // Only the inbox table was touched: no signal, no mail, no other table.
    expect(Object.keys(db.tables).filter((t) => (db.tables[t] ?? []).length > 0)).toEqual(['holler_bid_inbox']);
    expect(JSON.stringify(rows(db)[0])).not.toContain('evil.example/collect?key=1');
  });
});

describe('ingest: e-mails whose body could not be fetched', () => {
  it('stores one unparsed row with the reason; a redelivery that fetches the body replaces it', async () => {
    const { db, deps } = setup();
    const key = 'r:abc';
    const failed = mail(FIXTURES.civicplusMarietta, { emailKey: key, text: '', html: null, bodyError: 'Resend receiving API: rate_limit_exceeded' });
    expect(await ingestEmail(deps, failed)).toMatchObject({ kind: 'stored', unparsed: 1 });
    expect(rows(db)[0].error).toContain(BODY_FAILED);
    expect(await ingestEmail(deps, failed)).toEqual({ kind: 'already', rows: 1 });
    const ok = await ingestEmail(deps, mail(FIXTURES.civicplusMarietta, { emailKey: key }));
    expect(ok).toMatchObject({ kind: 'stored', drafts: 1 });
    expect(rows(db).map((r) => r.parse_status)).toEqual(['parsed']);
  });
});

describe('contentKey', () => {
  it('is stable for one message and differs between messages', () => {
    const a = { from: 'a@x.gov', subject: 's', text: 't', to: ['b@y.com'] };
    expect(contentKey(a)).toBe(contentKey({ ...a }));
    expect(contentKey(a)).not.toBe(contentKey({ ...a, text: 'u' }));
    expect(contentKey(a)).toMatch(/^h:[0-9a-f]{40}$/);
  });
});
