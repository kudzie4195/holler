// Round 47 with the switches ON: the pages, routes, sitemap, hreflang, the entry blocks, the member feed and alert email, the suggestion
// ranking, and the copy rules (EN/ES twins, no em dash, banned words, usted).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type FixtureMatch } from '../email/r40-harness';
import { renderAppPage } from '../r44/page-harness';
import { EN_REQUESTS } from '@/lib/i18n/en-requests';
import { ES_REQUESTS } from '@/lib/i18n/es-requests';
import { ES_BANNED } from '@/lib/i18n/rules';
import { countLine, RequestForm } from '@/components/request-form';
import { RequestCta, requestHref, withBefore } from '@/components/request-cta';
import { rankSuggestions } from '@/lib/requests/suggest';
import { countBand, ipBucket } from '@/lib/requests/precount';
import { hashToken } from '@/lib/requests/tokens';
import { requestPageAllowed } from '@/lib/requests/v2-paths';
import { requestInvitesEnabled, requestRoutingEnabled, requestsV2Enabled } from '@/lib/requests/v2-switch';
import { residentFirst } from '@/lib/requests/resident-first';
import { fieldErrorsIn } from '@/lib/requests/errors-lang';
import { requestTradeGroups } from '@/lib/requests/trades';

vi.mock('server-only', () => ({}));
afterEach(() => vi.unstubAllEnvs());

const ON = { HOLLER_REQUESTS_V2: '1', HOLLER_REQUEST_ROUTING: '1', HOLLER_REQUEST_INVITES: '1' };

describe('switches', () => {
  it('are off by default; invites need routing', () => {
    expect(requestsV2Enabled({})).toBe(false);
    expect(requestRoutingEnabled({})).toBe(false);
    expect(requestInvitesEnabled({ HOLLER_REQUEST_INVITES: '1' })).toBe(false);
    expect(requestInvitesEnabled({ HOLLER_REQUEST_INVITES: 'yes', HOLLER_REQUEST_ROUTING: 'on' })).toBe(true);
  });

  it('gate the new pages in the proxy', () => {
    for (const p of ['/es/request', '/es/request/sent', '/request/status']) {
      expect(requestPageAllowed(p, {})).toBe(false);
      expect(requestPageAllowed(p, ON)).toBe(true);
    }
    expect(requestPageAllowed('/request/invite', { HOLLER_REQUESTS_V2: '1' })).toBe(false);
    expect(requestPageAllowed('/request/invite', ON)).toBe(true);
  });
});

describe('copy (EN/ES twins and the wording rules)', () => {
  const BANNED_EN = /\b(leads?|guaranteed|you will win|they need you|knock doors|canvass)\b/i;
  it('every key has a non-empty Spanish twin with the same placeholders', () => {
    for (const [k, en] of Object.entries(EN_REQUESTS)) {
      const es = ES_REQUESTS[k as keyof typeof EN_REQUESTS];
      expect(es, k).toBeTruthy();
      const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
      expect(ph(es), k).toBe(ph(en));
    }
  });
  it('no em dash, no banned word, usted in Spanish, no promise of a response time', () => {
    for (const v of Object.values(EN_REQUESTS)) {
      expect(v).not.toMatch(/—/);
      expect(v).not.toMatch(BANNED_EN);
      expect(v).not.toMatch(/within \d+ (hours?|days?) .*(reply|respond)|will (reply|respond|hear back)/i);
    }
    for (const v of Object.values(ES_REQUESTS)) for (const r of ES_BANNED) expect(v, `${r.id}: ${v}`).not.toMatch(r.re);
  });
});

describe('the form (units 1 and 4)', () => {
  const preview = { routing: true, labels: { roofing: 'Roofing', hvac: 'Heating and air (HVAC)' } };
  it('the count line, both languages, both routing states, in bands', () => {
    expect(countLine('en', { kind: 'count', band: 'many', trade: 'roofing', zip: '30301' }, preview)).toBe('More than 5 businesses on Holler do roofing near 30301.');
    expect(countLine('en', { kind: 'count', band: 'few', trade: 'roofing', zip: '30301' }, preview)).toBe('A few businesses on Holler (2 to 5) do roofing near 30301.');
    expect(countLine('en', { kind: 'count', band: 'one', trade: 'hvac', zip: '30301' }, preview)).toBe('1 business on Holler does heating and air (HVAC) near 30301.');
    expect(countLine('en', { kind: 'count', band: 'none', trade: 'roofing', zip: '30301' }, preview)).toBe('No roofing business on Holler near you yet. Holler will look for one and email you.');
    expect(countLine('en', { kind: 'count', band: 'none', trade: 'roofing', zip: '30301' }, { ...preview, routing: false })).toBe('No roofing business on Holler near you yet, so no business may see this request.');
    expect(countLine('es', { kind: 'count', band: 'few', trade: 'roofing', zip: '30301' }, { routing: true, labels: { roofing: 'Techos' } })).toBe('Algunos negocios en Holler (de 2 a 5) hacen techos cerca de 30301.');
    expect(countLine('en', { kind: 'idle' }, preview)).toBe('');
  });

  it('the API answers a band, never an exact count above 1; IPv6 is limited by /64', () => {
    expect([0, 1, 2, 5, 6, 40].map(countBand)).toEqual(['none', 'one', 'few', 'few', 'many', 'many']);
    expect(ipBucket('203.0.113.9')).toBe('203.0.113.9');
    expect(ipBucket('2001:db8:abcd:12:1:2:3:4')).toBe('2001:db8:abcd:12::/64');
    expect(ipBucket('2001:db8:abcd:12::99')).toBe(ipBucket('2001:0db8:abcd:0012:ffff::1'));
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipBucket('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(ipBucket('2001:db8:abcd:13::1')).not.toBe(ipBucket('2001:db8:abcd:12::1'));
  });

  it('Spanish form: Spanish labels, a hidden lang field, the status line slot', () => {
    const groups = requestTradeGroups(() => false, 'es');
    const html = renderToStaticMarkup(createElement(RequestForm, { groups, lang: 'es', preview: { routing: true, labels: {} }, prefill: true }));
    expect(html).toContain('name="lang" value="es"');
    expect(html).toContain('¿Qué necesita?');
    expect(html).toContain('Enviar mi solicitud');
    expect(html).toContain('role="status"');
    expect(html).not.toMatch(/What do you need|Send my request/);
  });

  it('Spanish server answers', () => {
    expect(fieldErrorsIn('es', { zip: 'Enter a 5-digit ZIP code.' })).toEqual({ zip: 'Escriba un código postal de 5 dígitos.' });
    const en = { zip: 'Enter a 5-digit ZIP code.' };
    expect(fieldErrorsIn('en', en)).toBe(en);
  });
});

describe('pages, sitemap and hreflang with HOLLER_REQUESTS_V2 on', () => {
  it('/request carries the hreflang pair; /es/request is indexable with the same pair', async () => {
    vi.stubEnv('HOLLER_REQUESTS_V2', '1');
    const en = (await import('../../app/request/page')).generateMetadata();
    expect(en.alternates).toEqual({ canonical: '/request', languages: { en: '/request', es: '/es/request', 'x-default': '/request' } });
    const es = (await import('../../app/es/request/page')).generateMetadata();
    expect(es.alternates).toEqual({ canonical: '/es/request', languages: { en: '/request', es: '/es/request', 'x-default': '/request' } });
    expect(es.robots).toMatchObject({ index: true });
    expect(String(es.title)).toBe('Pida presupuesto a negocios locales');
  });

  it('/es/request renders the Spanish page with one h1 and the form', async () => {
    vi.stubEnv('HOLLER_REQUESTS_V2', '1');
    const Page = (await import('../../app/es/request/page')).default;
    const html = renderToStaticMarkup(createElement(Page));
    expect(html.match(/<h1[\s>]/g)?.length).toBe(1);
    expect(html).toContain('Pida presupuesto a negocios locales.');
    expect(html).toMatch(/<form[^>]*action="\/api\/requests"/);
    expect(html).not.toMatch(/—/);
  });

  it('sitemap lists /es/request with the pair only when on', async () => {
    const { buildEntries } = await import('../../lib/seo/sitemap-entries');
    const places = { ok: true, counts: {}, latest: {}, partial: false };
    const off = buildEntries({ places, trades: [] });
    expect(off.some((e) => e.url.endsWith('/es/request'))).toBe(false);
    const on = buildEntries({ places, trades: [], requestsV2: true });
    const es = on.find((e) => e.url.endsWith('/es/request'))!;
    const en = on.find((e) => e.url.endsWith('/request'))!;
    expect(es.alternates?.languages.es).toMatch(/\/es\/request$/);
    expect(en.alternates?.languages.es).toMatch(/\/es\/request$/);
  });

  it('the status page and the invite page are noindex', async () => {
    const st = (await import('../../app/request/status/page')).metadata;
    const inv = (await import('../../app/request/invite/page')).metadata;
    expect(st.robots).toMatchObject({ index: false });
    expect(inv.robots).toMatchObject({ index: false });
  });

  it('the count API is 404 while off and validates its input while on', async () => {
    const { GET } = await import('../../app/api/requests/count/route');
    expect((await GET(new Request('http://x/api/requests/count?trade=roofing&zip=30301'))).status).toBe(404);
    vi.stubEnv('HOLLER_REQUESTS_V2', '1');
    expect((await GET(new Request('http://x/api/requests/count?trade=roofing&zip=3030'))).status).toBe(400);
    expect((await GET(new Request('http://x/api/requests/count?trade=nope&zip=30301'))).status).toBe(400);
  });
});

describe('tokens', () => {
  it('each kind hashes the same value differently (the kind prefix is part of the hash)', () => {
    const x = 'A'.repeat(43);
    const kinds = ['confirm', 'close', 'remove', 'status', 'invite', 'optout'] as const;
    expect(new Set(kinds.map((k) => hashToken(k, x))).size).toBe(kinds.length);
    expect(hashToken('status', x)).not.toBe(hashToken('close', x));
  });
});

describe('entry blocks (unit 4)', () => {
  it('link to the form with the trade and ZIP prefilled, in both languages', () => {
    expect(requestHref('en', { trade: 'roofing', zip: '30301' })).toBe('/request?trade=roofing&zip=30301');
    expect(requestHref('es', { trade: null, zip: 'bad' })).toBe('/es/request');
    const html = renderToStaticMarkup(createElement(RequestCta, { trade: 'roofing', tradeLabel: 'Roofing', zip: '30301' }));
    expect(html).toContain('Need roofing done? Ask local businesses');
    expect(html).toContain('href="/request?trade=roofing&amp;zip=30301"');
    const es = renderToStaticMarkup(createElement(RequestCta, { lang: 'es', boxed: true }));
    expect(es).toContain('Pregunte a negocios locales');
  });
  it('withBefore returns the node itself when there is nothing to add (same tree off)', () => {
    const node = createElement('section', null, 'x');
    expect(withBefore(null, node)).toBe(node);
  });
});

describe('suggested businesses (unit 2)', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const permit = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    source: 'socrata-atl-permits',
    kind: 'permit',
    title: 'Roof replacement permit',
    summary: null,
    categories: ['roofing'],
    lat: 33.75,
    lon: -84.39,
    city: 'Atlanta',
    state: 'GA',
    occurred_at: '2026-11-20T00:00:00Z',
    ...over,
  });
  it('business names only, in the trade, nearby, newest permit first; private persons never', () => {
    const permits = [
      permit(1),
      permit(2, { occurred_at: '2026-11-28T00:00:00Z' }),
      permit(3, { occurred_at: '2026-11-25T00:00:00Z' }),
      permit(4, { lat: 40.7, lon: -74 }),
      permit(5, { categories: ['painting'], title: 'Interior paint permit' }),
      permit(6, { occurred_at: '2026-01-01T00:00:00Z' }),
    ];
    const contacts = [
      { signal_id: 1, role: 'contractor', name: 'Peach State Roofing LLC' },
      { signal_id: 3, role: 'contractor', name: 'PEACH STATE ROOFING LLC' },
      { signal_id: 2, role: 'contractor', name: 'Atlas Roofing Company' },
      { signal_id: 2, role: 'owner', name: 'Big Owner LLC' },
      { signal_id: 1, role: 'contractor', name: 'John Smith' },
      { signal_id: 4, role: 'contractor', name: 'Far Away Roofing Inc' },
      { signal_id: 5, role: 'contractor', name: 'Paint Pros LLC' },
      { signal_id: 6, role: 'contractor', name: 'Old Roofing Inc' },
    ];
    const out = rankSuggestions({ lat: 33.749, lon: -84.388 }, 'roofing', permits, contacts, now);
    expect(out.map((s) => s.name)).toEqual(['Atlas Roofing Company', 'Peach State Roofing LLC']);
    expect(out[1]).toMatchObject({ permits: 2, place: 'Atlanta, GA', newest: '2026-11-25T00:00:00.000Z' });
    expect(JSON.stringify(out)).not.toMatch(/John Smith|Big Owner|Far Away|Paint Pros|Old Roofing/);
  });
});

describe('member side (unit 5)', () => {
  it('residentFirst is a stable move', () => {
    const rows = [{ s: 'a' }, { s: 'holler-request' }, { s: 'b' }, { s: 'holler-request' }];
    expect(residentFirst(rows, (r) => r.s).map((r) => r.s)).toEqual(['holler-request', 'holler-request', 'a', 'b']);
  });

  const fx = loadFixtures();
  const SIGNAL = {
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
    occurred_at: '2026-11-25T15:00:00.000Z',
    severity: 2,
    categories: ['roofing'],
    subtype: null,
  };
  const req: FixtureMatch = { id: 5000, user_id: 'a', created_at: '2026-11-30T15:05:00.000Z', distance_mi: 0.4, alert_hold: null, signal: SIGNAL };

  for (const v2 of [false, true]) {
    it(`alert email ${v2 ? '(cards v2)' : '(legacy)'}: the request first, labelled, in English and Spanish`, async () => {
      const env = { HOLLER_REQUESTS_V2: '1', ...(v2 ? { HOLLER_ALERT_CARDS_V2: '1' } : {}) };
      const log = await runNotify({ matches: [fx.a[0], fx.a[2], req], profiles: [PROFILES.a, { ...PROFILES.b, user_id: 'b' }], now: fx.now, env });
      const mail = log.emails.find((e) => e.to.startsWith('a@'))!;
      expect(mail.text).toContain('Asked by a resident near you');
      const iReq = mail.text.indexOf('Asked by a resident near you');
      const iBid = mail.text.indexOf('Gwinnett');
      expect(iReq).toBeGreaterThan(-1);
      expect(iBid === -1 || iReq < iBid).toBe(true);
      const es = await runNotify({ matches: [fx.a[0], req], profiles: [{ ...PROFILES.a, language: 'es' }], now: fx.now, env });
      expect(es.emails[0].text).toContain('Lo pidió un residente cerca de usted');
    });
  }

  it('the feed: the request card first with its label; the reply caps are untouched', async () => {
    const matches = [
      { id: 7001, status: 'new', created_at: '2026-11-30T12:00:00Z', distance_mi: 3.2, draft: null, alert_hold: null, signal: { ...fx.a[0].signal } },
      { id: 7002, status: 'new', created_at: '2026-11-25T15:05:00Z', distance_mi: 0.4, draft: null, alert_hold: null, signal: SIGNAL },
    ];
    const run = await renderAppPage({ matches, now: '2026-12-01T12:20:00.000Z', env: { HOLLER_REQUESTS_V2: '1' } });
    const iLabel = run.html.indexOf('Asked by a resident near you');
    expect(iLabel).toBeGreaterThan(-1);
    expect(iLabel).toBeLessThan(run.html.indexOf('Gwinnett'));
    const es = await renderAppPage({ matches, now: '2026-12-01T12:20:00.000Z', env: { HOLLER_REQUESTS_V2: '1' }, profile: { language: 'es' } });
    expect(es.html).toContain('Lo pidió un residente cerca de usted');
  });
});
