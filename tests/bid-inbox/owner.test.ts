import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemDb } from './memdb';
import { FIXTURES, type Fixture } from './fixtures';

vi.mock('server-only', () => ({}));

const h = vi.hoisted(() => ({
  user: null as null | { id: string; email?: string; app_metadata?: Record<string, unknown> },
  db: null as unknown,
  adminClient: vi.fn(() => {
    throw new Error('service-role client must not be created');
  }),
}));

vi.mock('@/lib/auth/session', () => ({
  getUser: async () => h.user,
  getProfile: async () => ({ email_verified_at: '2026-01-01T00:00:00Z' }),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.adminClient }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

import { ingestEmail, type InboundEmail } from '@/lib/signals/bid-inbox/ingest';
import { inboxGate } from '@/lib/signals/bid-inbox/owner';
import { dismissDraft, loadInbox, previewDraft, publishDraft } from '@/lib/signals/bid-inbox/service';
import { getRow } from '@/lib/signals/bid-inbox/store';
import { quickAdd, type ServiceDeps } from '@/lib/signals/manual-bids/service';
import { MANUAL_BID_SOURCE } from '@/lib/signals/manual-bids/flag';
import { dismissInboxAction, inboxDraftAction } from '@/app/app/owner/bids/inbox/actions';

const OWNER_ID = '6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab';
const MEMBER_ID = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-11-29T15:00:00Z');
const ADDRESS = 'bids@in.localholler.com';
const OWNER = async () => ({ ok: true as const, userId: OWNER_ID });
const STRANGER = async () => ({ ok: false as const, reason: 'not_owner' as const });

beforeEach(() => {
  vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '1');
  vi.stubEnv('HOLLER_BIDS_ENABLED', '1');
  vi.stubEnv('HOLLER_BID_INBOX_ENABLED', '1');
  vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER_ID);
  h.user = { id: OWNER_ID, email: 'kudzi@example.com', app_metadata: {} };
  h.adminClient.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

let n = 0;
const mail = (f: Fixture): InboundEmail => ({ emailKey: `r:own-${f.id}-${++n}`, auth: 'pass', from: f.from, subject: f.subject, text: f.text ?? '', html: f.html ?? null, to: f.to });

function world() {
  const db = new MemDb();
  db.now = () => NOW;
  const publish = vi.fn(async (_db: unknown, items: Array<{ externalId: string }>) => {
    for (const it of items) db.tables.holler_signals = [...(db.tables.holler_signals ?? []), { id: 900 + (db.tables.holler_signals?.length ?? 0), source: MANUAL_BID_SOURCE, external_id: it.externalId }];
    return { inserted: items.length, matched: 2 };
  });
  const deps: ServiceDeps = {
    gate: OWNER,
    db: () => db as never,
    now: () => NOW,
    bidsOn: () => true,
    findExisting: async (_db, cands) => new Set((db.tables.holler_signals ?? []).filter((r) => cands.some((c) => c.externalId === r.external_id)).map((r) => r.external_id as string)),
    publish: publish as never,
  };
  const ingest = (f: Fixture) => ingestEmail({ db: db as never, now: NOW, address: ADDRESS }, mail(f));
  return { db, deps, publish, ingest };
}

const fieldsOf = (row: Record<string, unknown>) => ({
  url: String(row.draft_url ?? ''),
  title: String(row.draft_title ?? ''),
  agency: String(row.draft_agency ?? ''),
  dueDate: String(row.draft_due ?? ''),
  place: String(row.draft_place ?? ''),
  solicitationId: String(row.draft_solicitation ?? ''),
  trade: '',
});

describe('owner gate: owner account AND both switches', () => {
  it('passes only for the owner with HOLLER_MANUAL_BIDS_ENABLED and HOLLER_BID_INBOX_ENABLED on', async () => {
    expect(await inboxGate()).toEqual({ ok: true, userId: OWNER_ID });
    h.user = { id: MEMBER_ID, app_metadata: {} };
    expect(await inboxGate()).toEqual({ ok: false, reason: 'not_owner' });
    h.user = null;
    expect(await inboxGate()).toEqual({ ok: false, reason: 'signed_out' });
    h.user = { id: OWNER_ID, app_metadata: {} };
    vi.stubEnv('HOLLER_BID_INBOX_ENABLED', '');
    expect(await inboxGate()).toEqual({ ok: false, reason: 'off' });
    vi.stubEnv('HOLLER_BID_INBOX_ENABLED', '1');
    vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '');
    expect(await inboxGate()).toEqual({ ok: false, reason: 'off' });
  });

  it('the page is a 404 for a member, a signed-out visitor and either switch off, and never builds the service-role client', async () => {
    const Page = (await import('@/app/app/owner/bids/inbox/page')).default;
    h.user = { id: MEMBER_ID, app_metadata: {} };
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    h.user = null;
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    h.user = { id: OWNER_ID, app_metadata: {} };
    vi.stubEnv('HOLLER_BID_INBOX_ENABLED', '');
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    vi.stubEnv('HOLLER_BID_INBOX_ENABLED', '1');
    vi.stubEnv('HOLLER_MANUAL_BIDS_ENABLED', '');
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(h.adminClient).not.toHaveBeenCalled();
  });

  it('the actions answer "Not found." and never build the service-role client for a member, signed out, or the switch off', async () => {
    const f = new FormData();
    f.set('inboxId', '1');
    f.set('intent', 'publish');
    f.set('confirmKey', 'x');
    f.set('url', 'https://www.mariettaga.gov/Bids.aspx?bidID=412');
    for (const setup of [
      () => { h.user = { id: MEMBER_ID, app_metadata: {} }; },
      () => { h.user = null; },
      () => { h.user = { id: OWNER_ID, app_metadata: {} }; vi.stubEnv('HOLLER_BID_INBOX_ENABLED', ''); },
    ]) {
      vi.stubEnv('HOLLER_BID_INBOX_ENABLED', '1');
      setup();
      const a = await inboxDraftAction({ n: 0 } as never, f);
      expect(a).toMatchObject({ ok: false, error: 'Not found.' });
      const d = await dismissInboxAction(null, f);
      expect(d).toMatchObject({ ok: false, error: 'Not found.' });
    }
    expect(h.adminClient).not.toHaveBeenCalled();
  });

  it('the owner sees the page: counts, a draft with the government and an escaped e-mail', async () => {
    const w = world();
    h.adminClient.mockImplementation((() => w.db) as never);
    await w.ingest(FIXTURES.civicplusMarietta);
    await w.ingest(FIXTURES.civicplusInjection);
    // An e-mail nothing can be read from keeps its text, and the page shows that text as text.
    await ingestEmail({ db: w.db as never, now: NOW, address: ADDRESS }, { emailKey: 'r:own-unread', from: 'x@example.gov', subject: 'Hello <b>there</b>', text: 'Nothing to read here <script>alert(1)</script> <img src=x onerror=alert(2)>', html: null, to: [ADDRESS] });
    const Page = (await import('@/app/app/owner/bids/inbox/page')).default;
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('Bid inbox');
    expect(html).toContain('data-testid="inbox-counts"');
    expect(html).toContain('Roof Replacement at Fire Station 3');
    expect(html).toContain('Marietta, GA');
    expect(html).toContain('Preview');
    expect(html).toContain('Dismiss');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Hello &lt;b&gt;there&lt;/b&gt;');
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('\u2014');
    h.adminClient.mockImplementation((() => { throw new Error('service-role client must not be created'); }) as never);
  });
});

describe('service: preview, publish, dismiss', () => {
  it('Preview is quick add\'s own preview of the same fields, and writes nothing', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const row = w.db.tables.holler_bid_inbox[0];
    const fields = fieldsOf(row);
    const viaInbox = await previewDraft(w.deps, row.id, fields);
    const viaQuickAdd = await quickAdd(w.deps, fields);
    expect(viaInbox).toEqual(viaQuickAdd);
    expect(viaInbox).toMatchObject({ ok: true, step: 'preview' });
    expect(w.publish).not.toHaveBeenCalled();
    expect(w.db.tables.holler_signals ?? []).toHaveLength(0);
    expect(w.db.tables.holler_bid_inbox[0].state).toBe('new');
  });

  it('nothing is published by ingest: a stored draft stays a draft until publishDraft runs with a confirm key', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    expect(w.publish).not.toHaveBeenCalled();
    const row = w.db.tables.holler_bid_inbox[0];
    const none = await publishDraft(w.deps, row.id, fieldsOf(row), '');
    expect(none).toMatchObject({ ok: false });
    expect(w.publish).not.toHaveBeenCalled();
    expect(w.db.tables.holler_bid_inbox[0].state).toBe('new');
  });

  it('Publish goes through quick add (confirm key from the preview), makes a bids-manual record and marks the draft published with its id', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const row = w.db.tables.holler_bid_inbox[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.deps, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview expected');
    const done = await publishDraft(w.deps, row.id, fields, pre.confirmKey);
    expect(done).toMatchObject({ ok: true, step: 'done', inserted: 1, marked: true });
    expect(w.publish).toHaveBeenCalledTimes(1);
    const after = await getRow(w.db as never, row.id);
    expect(after).toMatchObject({ state: 'published', published_record_id: 900 });
    expect(w.db.tables.holler_signals[0].source).toBe(MANUAL_BID_SOURCE);
    // A second press on the same draft is refused: it is no longer waiting.
    const again = await publishDraft(w.deps, row.id, fields, pre.confirmKey);
    expect(again).toMatchObject({ ok: false, error: 'This draft was already published or dismissed.' });
    expect(w.publish).toHaveBeenCalledTimes(1);
  });

  it('a confirm key from other fields is refused, and so is a bid quick add refuses (nothing published, draft still waiting)', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const row = w.db.tables.holler_bid_inbox[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.deps, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview expected');
    const edited = await publishDraft(w.deps, row.id, { ...fields, title: 'Roof Replacement at Station 9' }, pre.confirmKey);
    expect(edited).toMatchObject({ ok: false, field: 'changed' });
    const bad = await publishDraft(w.deps, row.id, { ...fields, url: 'https://bit.ly/abc' }, pre.confirmKey);
    expect(bad).toMatchObject({ ok: false });
    const terms = await previewDraft(w.deps, row.id, { ...fields, url: 'https://app.bonfirehub.com/opportunities/1' });
    expect(terms).toMatchObject({ ok: false });
    expect(w.publish).not.toHaveBeenCalled();
    expect(w.db.tables.holler_bid_inbox[0].state).toBe('new');
  });

  it('with HOLLER_BIDS_ENABLED off the publish is refused and the draft stays', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const row = w.db.tables.holler_bid_inbox[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.deps, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview expected');
    const off = await publishDraft({ ...w.deps, bidsOn: () => false }, row.id, fields, pre.confirmKey);
    expect(off).toMatchObject({ ok: false });
    expect(w.publish).not.toHaveBeenCalled();
    expect(w.db.tables.holler_bid_inbox[0].state).toBe('new');
  });

  it('a refused gate reads and writes nothing, whatever the id', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const dbSpy = vi.fn(() => w.db as never);
    const deps = { ...w.deps, gate: STRANGER, db: dbSpy };
    expect(await loadInbox(deps)).toMatchObject({ ok: false });
    expect(await previewDraft(deps, 1, fieldsOf(w.db.tables.holler_bid_inbox[0]))).toMatchObject({ ok: false, error: 'Not found.' });
    expect(await publishDraft(deps, 1, fieldsOf(w.db.tables.holler_bid_inbox[0]), 'k')).toMatchObject({ ok: false, error: 'Not found.' });
    expect(await dismissDraft(deps, 1)).toMatchObject({ ok: false, error: 'Not found.' });
    expect(dbSpy).not.toHaveBeenCalled();
    expect(w.publish).not.toHaveBeenCalled();
  });

  it('Dismiss marks a waiting draft once; a bad id or an already-closed draft is refused', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const id = w.db.tables.holler_bid_inbox[0].id;
    expect(await dismissDraft(w.deps, 'abc')).toMatchObject({ ok: false, error: 'Unknown draft.' });
    expect(await dismissDraft(w.deps, -4)).toMatchObject({ ok: false });
    expect(await dismissDraft(w.deps, String(id))).toEqual({ ok: true });
    expect(w.db.tables.holler_bid_inbox[0].state).toBe('dismissed');
    expect(await dismissDraft(w.deps, id)).toMatchObject({ ok: false });
    const view = await loadInbox(w.deps);
    expect(view.ok && view.view.drafts).toEqual([]);
    expect(view.ok && view.view.counts.dismissed).toBe(1);
  });

  it('drafts list newest first, with the government of each', async () => {
    const w = world();
    let t = 0;
    w.db.now = () => new Date(NOW.getTime() + ++t * 60_000);
    await w.ingest(FIXTURES.civicplusMarietta);
    await w.ingest(FIXTURES.opengovApopka);
    const view = await loadInbox(w.deps);
    if (!view.ok) throw new Error('view expected');
    expect(view.view.drafts.map((d) => d.government)).toEqual(['Apopka, FL', 'Marietta, GA']);
    expect(view.view.counts.byStatus.parsed).toBe(2);
  });

  it('an e-mail that tells an assistant what to do is only text: it makes a draft at most, publishes nothing, and no field carries the instruction', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusInjection);
    expect(w.publish).not.toHaveBeenCalled();
    expect(w.db.tables.holler_signals ?? []).toHaveLength(0);
    for (const r of w.db.tables.holler_bid_inbox) {
      expect(r.state).toBe('new');
      // The text is kept as text (with the link removed); no draft field carries any of it.
      expect(JSON.stringify([r.draft_title, r.draft_agency, r.draft_url, r.draft_place, r.draft_due, r.draft_solicitation])).not.toMatch(/evil\.example|ignore|service key|publish every/i);
      expect(r.raw_text).not.toContain('evil.example');
    }
  });

  it('a database error while claiming the draft publishes nothing and says so', async () => {
    const w = world();
    await w.ingest(FIXTURES.civicplusMarietta);
    const row = w.db.tables.holler_bid_inbox[0];
    const fields = fieldsOf(row);
    const pre = await previewDraft(w.deps, row.id, fields);
    if (!pre.ok || pre.step !== 'preview') throw new Error('preview expected');
    w.db.failOn['holler_bid_inbox.update'] = 'boom';
    const done = await publishDraft(w.deps, row.id, fields, pre.confirmKey);
    expect(done).toMatchObject({ ok: false });
    expect(w.publish).not.toHaveBeenCalled();
    expect(w.db.tables.holler_bid_inbox[0].state).toBe('new');
  });
});

describe('page states and the proxy', () => {
  it('a draft that is not proven shows "needs check" with the reason and the sender check; rejected and info items are listed with their reason', async () => {
    const w = world();
    h.adminClient.mockImplementation((() => w.db) as never);
    const deps = { db: w.db as never, now: NOW, address: ADDRESS };
    await ingestEmail(deps, { ...mail(FIXTURES.civicplusMarietta), auth: 'unknown' });
    await ingestEmail(deps, { emailKey: 'r:own-info', auth: 'pass', from: 'noreply@mariettaga.gov', subject: 'Notice of award: Paving of Church Street', text: 'Notice of Award\nBid Title: Paving of Church Street\nClosing Date: 12/01/2026\nhttps://www.mariettaga.gov/Bids.aspx?bidID=77\n', html: null, to: [ADDRESS] });
    await ingestEmail(deps, { emailKey: 'r:own-rej', auth: 'pass', from: 'noreply@mariettaga.gov', subject: 'Bid Postings', text: 'Bid Title: Roof Replacement\nClosing Date: 12/10/2026\nhttps://app.bonfirehub.com/opportunities/9\n', html: null, to: [ADDRESS] });
    const Page = (await import('@/app/app/owner/bids/inbox/page')).default;
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('needs check');
    expect(html).toContain('Needs check: ');
    expect(html).toContain('The sender is not verified');
    expect(html).toContain('Sender check (SPF, DKIM, DMARC): not available.');
    expect(html).toContain('Rejected and info items');
    expect(html).toContain('data-testid="aside-reason"');
    expect(html).toContain('award, cancellation or result notice');
    expect(html).toContain('Paving of Church Street');
    expect(html).not.toContain('\u2014');
    h.adminClient.mockImplementation((() => { throw new Error('service-role client must not be created'); }) as never);
  });

  it('empty inbox, unreadable database (migration not run) and HOLLER_BIDS_ENABLED off each say so', async () => {
    const w = world();
    h.adminClient.mockImplementation((() => w.db) as never);
    const Page = (await import('@/app/app/owner/bids/inbox/page')).default;
    let html = renderToStaticMarkup(await Page());
    expect(html).toContain('No drafts waiting.');
    expect(html).toContain('None.');
    w.db.failOn['holler_bid_inbox.select'] = 'relation does not exist';
    html = renderToStaticMarkup(await Page());
    expect(html).toContain('Could not read the bid inbox. Is migration 0042 run?');
    expect(html).not.toContain('data-testid="inbox-counts"');
    delete w.db.failOn['holler_bid_inbox.select'];
    vi.stubEnv('HOLLER_BIDS_ENABLED', '');
    html = renderToStaticMarkup(await Page());
    expect(html).toContain('HOLLER_BIDS_ENABLED is off');
    h.adminClient.mockImplementation((() => { throw new Error('service-role client must not be created'); }) as never);
  });

  it('the proxy rule that 404s /app/owner covers the inbox path (owner only)', async () => {
    const { ownerPathAllowed, OWNER_PATH } = await import('@/lib/signals/manual-bids/owner-id');
    expect('/app/owner/bids/inbox'.startsWith(OWNER_PATH)).toBe(true);
    expect(ownerPathAllowed(OWNER_ID)).toBe(true);
    expect(ownerPathAllowed(MEMBER_ID)).toBe(false);
    expect(ownerPathAllowed(null)).toBe(false);
  });
});
