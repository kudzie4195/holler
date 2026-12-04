// Round 47 (request portal v2): with HOLLER_REQUESTS_V2, HOLLER_REQUEST_ROUTING and HOLLER_REQUEST_INVITES all off, every surface the
// round touches is byte-for-byte what it was. The snapshot files under __snapshots__/off were written by this test against untouched main
// at e593bb5 (before any round 47 change) and are committed as they came out. A change to any of them fails here.
// Covered: the /request and /request/sent pages (HTML and metadata), the request form, the four request emails, the confirm and close
// pages, the whole service flow over an in-memory database (create, confirm with and without a matching member, reply, close, purge:
// every write and every email), the sitemap entries, the feed page with a resident request card, and the notify run with one.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type FixtureMatch, type RunLog } from '../email/r40-harness';
import { renderAppPage } from '../r44/page-harness';
import { harness, tokenIn, VALID, T0 } from '../requests/helpers';

vi.mock('server-only', () => ({}));

const OFF = { HOLLER_REQUESTS_V2: '', HOLLER_REQUEST_ROUTING: '', HOLLER_REQUEST_INVITES: '' };

beforeEach(() => {
  for (const [k, v] of Object.entries(OFF)) vi.stubEnv(k, v);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Random ids, tokens and hashes replaced by stable names in order of first appearance, so a run can be compared byte for byte. */
function normalize(s: string): string {
  const seen = new Map<string, string>();
  const name = (kind: string) => (m: string) => {
    if (!seen.has(m)) seen.set(m, `<${kind}${[...seen.values()].filter((x) => x.startsWith(`<${kind}`)).length + 1}>`);
    return seen.get(m)!;
  };
  return s
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, name('uuid'))
    .replace(/req_[0-9a-f]{20}/g, name('pub'))
    .replace(/\b[0-9a-f]{64}\b/g, name('hash'))
    .replace(/(?<=token=|"token" value=")[A-Za-z0-9_-]{43}/g, name('tok'));
}

async function pageModule(path: string) {
  return (await import(path)) as { default: (p?: unknown) => unknown; metadata?: unknown; generateMetadata?: () => unknown };
}
async function metaOf(mod: { metadata?: unknown; generateMetadata?: () => unknown }) {
  return mod.generateMetadata ? await mod.generateMetadata() : mod.metadata;
}

describe('r47 off: public request pages are unchanged', () => {
  it('/request', async () => {
    const mod = await pageModule('../../app/request/page');
    const html = renderToStaticMarkup(createElement('div', null, (await mod.default()) as never)).replace(/></g, '>\n<');
    await expect(`${JSON.stringify(await metaOf(mod), null, 1)}\n${html}\n`).toMatchFileSnapshot('./__snapshots__/off/request-page.txt');
  });

  it('/request/sent', async () => {
    const mod = await pageModule('../../app/request/sent/page');
    const html = renderToStaticMarkup(createElement('div', null, (await mod.default()) as never)).replace(/></g, '>\n<');
    await expect(`${JSON.stringify(await metaOf(mod), null, 1)}\n${html}\n`).toMatchFileSnapshot('./__snapshots__/off/request-sent.txt');
  });

  it('the sitemap entries (no places, no trades)', async () => {
    const { buildEntries } = await import('../../lib/seo/sitemap-entries');
    const entries = buildEntries({ places: { ok: true, counts: {}, latest: {}, partial: false }, trades: [] });
    await expect(`${JSON.stringify(entries, null, 1)}\n`).toMatchFileSnapshot('./__snapshots__/off/sitemap.txt');
  });
});

describe('r47 off: request emails and link pages are unchanged', () => {
  it('the four emails', async () => {
    const e = await import('../../lib/email/request-emails');
    const out = [
      e.renderRequestConfirm({ confirmUrl: 'https://holler.test/request/confirm?token=abc', tradeLabel: 'Roofing', place: 'Atlanta, GA', summary: 'Roof leak over the kitchen.', openDays: 14, confirmDays: 7 }),
      e.renderRequestPublished({ tradeLabel: 'Roofing', place: 'Atlanta, GA', summary: 'Roof leak over the kitchen.', closeUrl: 'https://holler.test/request/close?token=abc', openDays: 14 }),
      e.renderRequestReply({ businessName: 'Acme Roofing LLC', businessPlace: 'Marietta, GA', message: 'We can look at it Tuesday morning.\nCall us.', tradeLabel: 'Roofing', place: 'Atlanta, GA', closeUrl: 'https://holler.test/request/close?token=abc', reportAddress: 'help@holler.test', replyRef: 'req_x-1' }),
      e.renderRequestAdmin({ tradeLabel: 'Roofing', place: 'Atlanta, GA', zip: '30301', description: 'Roof leak.', summary: 'Roof leak.', publicId: 'req_x', removeUrl: 'https://holler.test/request/close?token=rm' }),
    ];
    await expect(out.map((m) => `## ${m.subject}\n${m.text}\n${m.html}`).join('\n') + '\n').toMatchFileSnapshot('./__snapshots__/off/emails.txt');
  });

  it('the confirm and close pages, every state', async () => {
    const p = await import('../../lib/requests/pages');
    const tok = 'A'.repeat(43);
    const rs: Response[] = [
      p.confirmStep(tok),
      p.confirmStep('bad'),
      p.confirmAnswer({ state: 'confirmed', closeUrl: 'https://holler.test/request/close?token=x' }),
      p.confirmAnswer({ state: 'already_open', closeUrl: 'https://holler.test/request/close?token=x' }),
      p.confirmAnswer({ state: 'ended' }),
      p.confirmAnswer({ state: 'invalid' }),
      p.confirmAnswer({ state: 'error' }),
      p.closeStep(tok),
      p.closeAnswer({ state: 'closed' }),
      p.closeAnswer({ state: 'removed' }),
      p.closeAnswer({ state: 'already_closed' }),
      p.closeAnswer({ state: 'invalid' }),
      p.closeAnswer({ state: 'error' }),
    ];
    const out: string[] = [];
    for (const r of rs) out.push(`## ${r.status} ${JSON.stringify([...r.headers.entries()])}\n${await r.text()}`);
    await expect(out.join('\n') + '\n').toMatchFileSnapshot('./__snapshots__/off/link-pages.txt');
  });
});

describe('r47 off: the service flow writes and sends exactly what it did', () => {
  it('create, confirm (one member matched), reply, close, purge', async () => {
    const { createRequest, confirmRequest, replyToRequest, closeRequest, purgeEndedRequests } = await import('../../lib/requests/service');
    const h = harness();
    const writes: string[] = [];
    const origFrom = h.db.from.bind(h.db);
    h.db.from = ((t: string) => {
      const b = origFrom(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      for (const op of ['insert', 'update', 'delete', 'upsert']) {
        const orig = b[op].bind(b);
        b[op] = (...a: unknown[]) => (writes.push(`${t} ${op} ${JSON.stringify(a[0] ?? null)}`), orig(...a));
      }
      return b;
    }) as never;
    const r1 = await createRequest(h.deps, VALID, '203.0.113.9');
    const confirm = tokenIn(h.sent[0].text, '/request/confirm');
    const r2 = await confirmRequest(h.deps, confirm);
    const r3 = await confirmRequest(h.deps, confirm);
    const match = h.db.rows('holler_matches').find((m) => m.user_id === 'u-near');
    const r4 = await replyToRequest(h.deps, {
      user: { id: 'u-near', email: 'biz@near.test' },
      profile: { business_name: 'Near Roofing LLC', city: 'Atlanta', state: 'GA', email_verified_at: '2026-11-01T00:00:00Z', subscription_status: 'trialing', trial_ends_at: '2026-12-31T00:00:00Z' },
      matchId: match?.id,
      message: 'We can come by Tuesday to take a look at the roof.',
    });
    const close = tokenIn(h.sent[h.sent.length - 1].text, '/request/close');
    const r5 = await closeRequest(h.deps, close);
    h.setNow(new Date(T0.getTime() + 40 * 86_400_000));
    const r6 = await purgeEndedRequests(h.deps.db, new Date(T0.getTime() + 40 * 86_400_000));
    const out = [
      '## results',
      JSON.stringify([r1, r2, r3, r4, r5, r6]),
      '## writes',
      ...writes,
      '## tables',
      JSON.stringify(h.db.tables, null, 1),
      ...h.sent.flatMap((m, i) => [`## email ${i + 1} to ${m.to} reply-to ${m.replyTo ?? ''}`, `subject: ${m.subject}`, m.text, m.html]),
      '',
    ];
    await expect(normalize(out.join('\n'))).toMatchFileSnapshot('./__snapshots__/off/flow-matched.txt');
  });

  it('confirm with no matching member', async () => {
    const { createRequest, confirmRequest } = await import('../../lib/requests/service');
    const h = harness({ holler_profiles: [] });
    await createRequest(h.deps, VALID, '203.0.113.9');
    const r = await confirmRequest(h.deps, tokenIn(h.sent[0].text, '/request/confirm'));
    const out = [JSON.stringify(r), JSON.stringify(h.db.tables, null, 1), ...h.sent.flatMap((m) => [m.subject, m.text]), ''];
    await expect(normalize(out.join('\n'))).toMatchFileSnapshot('./__snapshots__/off/flow-unmatched.txt');
  });
});

// A resident request matched to members a and u1 (Marietta, roofing), for the feed and the alert email.
const REQUEST_SIGNAL = {
  id: 990001,
  source: 'holler-request',
  external_id: 'req_0123456789abcdef0123',
  expires_at: '2026-12-14T12:00:00.000Z',
  kind: 'ask',
  title: 'Service request in Marietta: Roofing',
  summary: null,
  url: 'https://localholler.com/request',
  city: 'Marietta',
  state: 'GA',
  county: null,
  zip: '30060',
  lat: 33.95,
  lon: -84.55,
  occurred_at: '2026-11-30T15:00:00.000Z',
  severity: 2,
  categories: ['roofing'],
  subtype: null,
};

function serialize(log: RunLog): string {
  return [
    '## reads',
    ...log.reads,
    '## writes',
    ...log.writes,
    '## json',
    JSON.stringify(log.json, null, 1),
    ...log.emails.flatMap((e, i) => [`## email ${i + 1} to ${e.to}`, `subject: ${e.subject}`, '### text', e.text, '### html', e.html]),
    '',
  ].join('\n');
}

describe('r47 off: member side with a resident request card', () => {
  const fx = loadFixtures();
  const req: FixtureMatch = { id: 5000, user_id: 'a', created_at: '2026-11-30T15:05:00.000Z', distance_mi: 0.4, alert_hold: null, signal: REQUEST_SIGNAL };

  it('legacy digest', async () => {
    const log = await runNotify({ matches: [fx.a[0], fx.a[2], req], profiles: [PROFILES.a], now: fx.now, env: OFF });
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/off/notify-legacy.txt');
  });

  it('alert cards v2', async () => {
    const log = await runNotify({ matches: [fx.a[0], fx.a[2], req], profiles: [PROFILES.a], now: fx.now, env: { ...OFF, HOLLER_ALERT_CARDS_V2: '1' } });
    await expect(serialize(log)).toMatchFileSnapshot('./__snapshots__/off/notify-v2.txt');
  });

  it('the feed page', async () => {
    const matches = [
      { id: 7001, status: 'new', created_at: '2026-11-30T12:00:00Z', distance_mi: 3.2, draft: null, alert_hold: null, signal: { ...fx.a[0].signal } },
      { id: 7002, status: 'new', created_at: '2026-11-30T15:05:00Z', distance_mi: 0.4, draft: null, alert_hold: null, signal: REQUEST_SIGNAL },
    ];
    const run = await renderAppPage({ matches, now: '2026-12-01T12:20:00.000Z', env: OFF });
    await expect(`${run.html}\n## reads\n${run.reads.join('\n')}\n`).toMatchFileSnapshot('./__snapshots__/off/feed.txt');
  });
});
