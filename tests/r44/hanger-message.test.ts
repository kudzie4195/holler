// Round 44: the door hanger started from a card (ownership, block only) and "Copy a short message" (the existing drafter's rules).
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hangerPrefill, matchParam, tradeWordsFor } from '@/lib/act/hanger';
import { hangerLines } from '@/components/lists/door-hanger';
import { fallbackMessage, generateMessage, messagePromptFor } from '@/lib/ai/draft';
import { violatesDraftRules } from '@/lib/ai/fallback';
import { makeFake } from './fake';

vi.mock('server-only', () => ({}));

const violationSig = { source: 'socrata-austin-violations', kind: 'civic', subtype: 'violation', title: 'Code violation in Austin: overgrown yard', summary: '3500 block of MCNEIL DR | Overgrown yard', city: 'Austin', state: 'TX' };
const permitSig = { source: 'socrata-austin-permits', kind: 'permit', subtype: 'permit', title: 'New construction permit in Austin', summary: '1601 W 10TH ST, AUSTIN TX 78703 | $15,000 job value', city: 'Austin', state: 'TX' };
const db = () =>
  makeFake({
    holler_matches: [
      { id: 41, user_id: 'u1', signal: violationSig },
      { id: 42, user_id: 'u1', signal: permitSig },
      { id: 43, user_id: 'u2', signal: violationSig },
    ],
  });

describe('door hanger from a card', () => {
  it('reads ?match= strictly', () => {
    expect(matchParam('41')).toBe(41);
    for (const v of [undefined, '', '0', '-1', '4.1', '41abc', '1e3', '9999999999999999']) expect(matchParam(v)).toBeNull();
    expect(matchParam(['7', '8'])).toBe(7);
  });
  it('the member\'s own violation: the block, the trade, the records footer', async () => {
    expect(await hangerPrefill(db(), 'u1', 41, { categories: ['landscaping'] }, 'en')).toEqual({
      block: '3500 block of Mcneil Dr',
      trade: 'landscaping',
      records: true,
      byLang: { en: { block: '3500 block of Mcneil Dr', trade: 'landscaping' }, es: { block: 'cuadra 3500 de Mcneil Dr', trade: 'jardinería y paisajismo' } },
    });
    // A Spanish member starts in Spanish.
    expect(await hangerPrefill(db(), 'u1', 41, { categories: ['landscaping'] }, 'es')).toMatchObject({ block: 'cuadra 3500 de Mcneil Dr', trade: 'jardinería y paisajismo' });
  });
  it('another member\'s match, an unknown id or no id: no prefill at all', async () => {
    expect(await hangerPrefill(db(), 'u1', 43, { categories: ['landscaping'] }, 'en')).toBeNull();
    expect(await hangerPrefill(db(), 'u1', 999, { categories: ['landscaping'] }, 'en')).toBeNull();
    expect(await hangerPrefill(db(), 'u1', null, { categories: ['landscaping'] }, 'en')).toBeNull();
  });
  it('a permit never prefills its exact address', async () => {
    const p = await hangerPrefill(db(), 'u1', 42, { categories: ['roofing'] }, 'en');
    expect(p).toMatchObject({ trade: 'roofing', records: false });
    expect(p?.block).toBeUndefined();
    expect(JSON.stringify(p)).not.toMatch(/1601/);
  });
  it('trade words: lower case in a sentence, an acronym kept', () => {
    expect(tradeWordsFor(['roofing'], 'en')).toBe('roofing');
    expect(tradeWordsFor(['hvac'], 'en')).toBe('heating and air (HVAC)');
    expect(tradeWordsFor([], 'en')).toBe('');
  });
  it('the printed card: block, trade and the records footer; without act it is exactly as before', () => {
    const before = hangerLines('en', 'Acme', '555', false);
    expect(hangerLines('en', 'Acme', '555', false, undefined)).toEqual(before);
    const lines = hangerLines('en', 'Acme', '555', false, { block: '3500 block of Mcneil Dr', trade: 'landscaping', records: true });
    expect(lines[1]).toBe('Acme does landscaping work on the 3500 block of Mcneil Dr and nearby streets. If you would like a quote, call or text 555.');
    expect(lines[2]).toContain('streets named in public city records');
    expect(lines.join(' ')).not.toMatch(/permit/i);
    expect(hangerLines('es', 'Acme', '555', false, { block: 'cuadra 3500 de Mcneil Dr', trade: 'jardinería' })[1]).toBe('Acme hace trabajos de jardinería en la cuadra 3500 de Mcneil Dr y calles cercanas. Si desea un presupuesto, llame o envíe un mensaje al 555.');
    // Typed text is printed as typed, never filled.
    expect(hangerLines('en', '{phone}', '$&', false, { trade: '{block}' })[1]).toBe('{phone} does {block} work in your neighborhood. If you would like a quote, call or text $&.');
  });

  describe('the page with the switch on', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.doUnmock('next/server');
      vi.doUnmock('@/lib/auth/session');
      vi.doUnmock('@/lib/supabase/server');
      vi.resetModules();
    });
    it('prefills from the member\'s own card and shows the block; another member\'s id gives the plain hanger', async () => {
      vi.resetModules();
      vi.stubEnv('HOLLER_ACT_ON_CARD', '1');
      vi.doMock('next/server', () => ({ connection: async () => undefined }));
      const profile = { user_id: 'u1', business_name: 'Sample Landscaping Co', categories: ['landscaping'], language: 'en', subscription_status: 'active', plan: 'starter', trial_ends_at: null, created_at: '2026-11-01T00:00:00Z' };
      vi.doMock('@/lib/auth/session', () => ({ requireProfile: async () => ({ user: { id: 'u1' }, profile }) }));
      const fake = db();
      vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => fake }));
      const Page = (await import('@/app/app/lists/door-hanger/page')).default;
      const own = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ match: '41' }), params: Promise.resolve({}) } as never));
      expect(own).toContain('Started from your card: the 3500 block of Mcneil Dr.');
      expect(own).toContain('value="3500 block of Mcneil Dr"');
      expect(own).toContain('value="landscaping"');
      expect(own).toContain('Your profile has no phone number');
      expect(own).toContain('Sample Landscaping Co does landscaping work on the 3500 block of Mcneil Dr');
      const other = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ match: '43' }), params: Promise.resolve({}) } as never));
      expect(other).not.toContain('Started from your card');
      expect(other).not.toContain('3500 block');
      expect(other).toContain('Sample Landscaping Co serves your neighborhood.');
    });
  });
});

describe('copy a short message', () => {
  const input = { businessName: 'Acme Landscaping', categories: ['landscaping'], builder: 'Ontivity LLC', title: 'New construction permit in Austin', city: 'Austin' };
  it('the fallback: 3 lines, the builder by name, the business once, the drafter\'s wording rules', () => {
    const m = fallbackMessage(input);
    expect(m.split('\n')).toHaveLength(3);
    expect(m).toBe('Hello Ontivity LLC team,\nI run Acme Landscaping, and we do landscaping work around Austin.\nI saw your new permit and would be glad to help on that job if you need it.');
    expect(violatesDraftRules(m)).toBe(false);
    const es = fallbackMessage({ ...input, lang: 'es' });
    expect(es.split('\n')).toHaveLength(3);
    expect(violatesDraftRules(es, 'es')).toBe(false);
  });
  it('the prompt holds only what the card holds', () => {
    expect(messagePromptFor(input, 'en')).toBe('Business: Acme Landscaping\nWhat the business does: landscaping\nBusiness area: Austin\nBuilder named on the permit: Ontivity LLC\nPermit: New construction permit in Austin');
  });
  it('without AI credentials no model is called: the fixed message', async () => {
    const out = await generateMessage(input, { db: makeFake({}) as never, env: {} });
    expect(out).toEqual({ ok: true, draft: fallbackMessage(input), source: 'fallback' });
  });
  it('a model text that breaks the rules (a link, an em dash, the business twice, too long) is replaced by the fixed message', async () => {
    const { mockModel } = await import('../ai/mock-model');
    const model = (text: string) => mockModel(() => text).model;
    const { AiFakeDb } = await import('../ai/fake-db');
    const fake = new AiFakeDb();
    const good = 'Hello Ontivity LLC team,\nI run Acme Landscaping and we do landscaping in Austin.\nHappy to help on your new build if it is useful.';
    expect(await generateMessage(input, { db: fake as never, env: {}, model: model(good) as never })).toMatchObject({ ok: true, draft: good, source: 'ai' });
    for (const bad of [`${good} See acme.com`, good.replace(',', ' —'), `${good}\nAcme Landscaping again.`, `${good}\nline4\nline5`]) {
      expect(await generateMessage(input, { db: fake as never, env: {}, model: model(bad) as never })).toMatchObject({ ok: true, draft: fallbackMessage(input), source: 'fallback' });
    }
  });
});

describe('the message route', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it('switch off: 404 before anything is read', async () => {
    vi.resetModules();
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => { throw new Error('read while off'); } }));
    const { POST } = await import('@/app/api/act/message/route');
    const res = await POST(new Request('https://localholler.com/api/act/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"matchId":1}' }));
    expect(res.status).toBe(404);
    vi.doUnmock('@/lib/supabase/server');
  });

  it('switch on: signed out 401, another member\'s match 404, a permit with no builder 400, the member\'s own named permit gets 3 lines', async () => {
    vi.resetModules();
    vi.stubEnv('HOLLER_ACT_ON_CARD', '1');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://localholler.com');
    let user: { id: string } | null = null;
    const permit = { id: 70, source: 'socrata-austin-permits', kind: 'permit', subtype: 'permit', title: 'New construction permit in Austin', summary: null, city: 'Austin', state: 'TX' };
    const member = makeFake({
      holler_matches: [
        { id: 41, user_id: 'u1', signal: permit },
        { id: 42, user_id: 'u1', signal: { ...permit, id: 71 } },
        { id: 43, user_id: 'u2', signal: permit },
      ],
      holler_profiles: [{ user_id: 'u1', business_name: 'Acme Landscaping', categories: ['landscaping'], city: 'Austin', subscription_status: 'active', plan: 'starter', trial_ends_at: null }],
    });
    member.auth = { getUser: async () => ({ data: { user } }) };
    vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => member }));
    vi.doMock('@/lib/supabase/admin', () => ({ createAdminClient: () => makeFake({}) }));
    vi.doMock('@/lib/auth/ratelimit', async (orig) => ({ ...(await orig<object>()), hit: async () => 'ok' }));
    vi.doMock('@/lib/outreach/loader', () => ({
      loadMemberContacts: async (o: { signalIds: number[] }) => new Map(o.signalIds.filter((id) => id === 70).map((id) => [id, [{ signalId: id, role: 'contractor', name: 'Ontivity LLC' }]])),
    }));
    const { POST } = await import('@/app/api/act/message/route');
    const call = (matchId: number) => POST(new Request('https://localholler.com/api/act/message', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://localholler.com' }, body: JSON.stringify({ matchId }) }));
    expect((await call(41)).status).toBe(401);
    user = { id: 'u1' };
    expect((await call(43)).status).toBe(404);
    expect((await call(42)).status).toBe(400);
    const ok = await call(41);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { message: string; builder: string };
    expect(body.builder).toBe('Ontivity LLC');
    expect(body.message.split('\n')).toHaveLength(3);
    for (const m of ['@/lib/supabase/server', '@/lib/supabase/admin', '@/lib/auth/ratelimit', '@/lib/outreach/loader']) vi.doUnmock(m);
  });
});
