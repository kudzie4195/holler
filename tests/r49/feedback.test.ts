// Round 49 unit B: the site feedback form (HOLLER_FEEDBACK_WIDGET): the answers' checks, the spam checks, the route (JSON and the
// no-JavaScript form), the owner gate and page, the proxy, the health line, the yearly wipe, the button, the privacy sentence and the
// migration's guards.
import { readFileSync } from 'node:fs';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  usePathname: () => h.path,
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), connection: async () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ referer: 'https://localholler.com/local/illinois/chicago-il?x=1', host: 'localholler.com' }) }));
vi.mock('next/cache', async (orig) => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
const h = vi.hoisted(() => ({
  path: '/',
  user: null as null | { id: string },
  profile: true,
  hit: 'allowed' as 'allowed' | 'limited' | 'error',
  inserts: [] as { table: string; row: Record<string, unknown> }[],
  updates: [] as { table: string; row: Record<string, unknown>; filters: string[] }[],
  rows: [] as Record<string, unknown>[],
  insertError: null as null | { message: string },
}));
vi.mock('@/lib/auth/session', () => ({ getUser: async () => h.user, getProfile: async () => (h.profile ? { user_id: h.user?.id } : null) }));
vi.mock('@/lib/auth/ratelimit', async () => ({ ...(await import('@/lib/auth/limits')), hit: async () => h.hit }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const filters: string[] = [];
      const q: Record<string, unknown> = {};
      q.insert = (row: Record<string, unknown>) => {
        h.inserts.push({ table, row });
        return Promise.resolve({ error: h.insertError });
      };
      q.update = (row: Record<string, unknown>) => {
        h.updates.push({ table, row, filters });
        return q;
      };
      for (const m of ['select', 'order', 'limit', 'eq', 'is', 'lt', 'gte', 'or']) q[m] = (...a: unknown[]) => (filters.push(`${m}:${JSON.stringify(a)}`), q);
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: h.rows, error: null }).then(res);
      return q;
    },
  }),
}));

import { cleanPath, parseFeedback } from '@/lib/site-feedback/model';
import { checkFormToken, issueFormToken } from '@/lib/site-feedback/token';
import { feedbackLineFrom, purgeOldFeedback, submitFeedback, summarizeFeedback, type FeedbackListRow } from '@/lib/site-feedback/service';
import { feedbackWidgetEnabled } from '@/lib/site-feedback/switch';
import { feedbackWords } from '@/lib/site-feedback/words';
import { ownerFeedbackPathAllowed } from '@/lib/signals/manual-bids/owner-id';

const OWNER = '11111111-2222-4333-8444-555555555555';
const T0 = Date.parse('2026-12-04T12:00:00.000Z');
const tokenAgo = (s: number) => issueFormToken(T0 - s * 1000, 'sekret');

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'sekret');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://localholler.com');
  h.path = '/';
  h.user = null;
  h.profile = true;
  h.hit = 'allowed';
  h.inserts = [];
  h.updates = [];
  h.rows = [];
  h.insertError = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const on = () => vi.stubEnv('HOLLER_FEEDBACK_WIDGET', '1');

describe('the switch', () => {
  it('is off unless 1, true, on or yes', () => {
    expect(feedbackWidgetEnabled(undefined)).toBe(false);
    expect(feedbackWidgetEnabled('')).toBe(false);
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(feedbackWidgetEnabled(v)).toBe(true);
  });
});

describe('answers', () => {
  it('at least one answer; every question optional', () => {
    expect(parseFeedback({}, { userId: null })).toEqual({ ok: false, error: 'empty' });
    expect(parseFeedback({ email: 'a@b.co' }, { userId: null })).toEqual({ ok: false, error: 'empty' });
    for (const one of [{ missing_trade: 'roofing' }, { app_choice: 'android' }, { place: '60608' }, { message: 'Pool service please' }]) {
      expect(parseFeedback(one, { userId: null }).ok).toBe(true);
    }
  });
  it('only known trades and app choices; Other keeps up to 80 characters of its own words', () => {
    const r = parseFeedback({ missing_trade: 'other', missing_trade_other: ` Chimney\nsweep ${'x'.repeat(200)}`, app_choice: 'blackberry' }, { userId: null });
    expect(r.ok && r.row.missing_trade).toBe('other');
    expect(r.ok && r.row.missing_trade_other?.startsWith('Chimney sweep')).toBe(true);
    expect(r.ok && r.row.missing_trade_other?.length).toBe(80);
    expect(r.ok && r.row.app_choice).toBeNull();
    const bad = parseFeedback({ missing_trade: 'drop table', place: 'x' }, { userId: null });
    expect(bad.ok && bad.row.missing_trade).toBeNull();
    const notOther = parseFeedback({ missing_trade: 'roofing', missing_trade_other: 'nope' }, { userId: null });
    expect(notOther.ok && notOther.row.missing_trade_other).toBeNull();
  });
  it('an answer of only invisible characters (zero-width, bidi marks, spaces) is no answer (review P2-7)', () => {
    expect(parseFeedback({ message: '\u202e\u200b \u2060\ufeff', place: '\u200b', missing_trade_other: '\u200e' }, { userId: null })).toEqual({ ok: false, error: 'empty' });
    const r = parseFeedback({ message: '\u200bPools', place: '' }, { userId: null });
    expect(r.ok && r.row.message).toBe('\u200bPools');
  });
  it('a message over 1,000 characters is refused, not cut', () => {
    expect(parseFeedback({ message: 'a'.repeat(1001) }, { userId: null })).toEqual({ ok: false, error: 'message' });
    expect(parseFeedback({ message: 'a'.repeat(1000) }, { userId: null }).ok).toBe(true);
  });
  it('email: signed out only, checked; a member is linked by id and their email dropped', () => {
    expect(parseFeedback({ place: 'x', email: 'not an email' }, { userId: null })).toEqual({ ok: false, error: 'email' });
    const out = parseFeedback({ place: 'x', email: 'Owner@Example.com' }, { userId: null });
    expect(out.ok && out.row.email).toBe('owner@example.com');
    const member = parseFeedback({ place: 'x', email: 'Owner@Example.com' }, { userId: OWNER });
    expect(member.ok && member.row).toMatchObject({ email: null, user_id: OWNER });
  });
  it('the page path never carries a query string, a fragment or another host', () => {
    expect(cleanPath('/local/illinois/chicago-il?zip=60608#x')).toBe('/local/illinois/chicago-il');
    expect(cleanPath('https://evil.test/a/b?c')).toBe('/a/b');
    expect(cleanPath('//evil.test/a')).toBe('/');
    expect(cleanPath('javascript:alert(1)')).toBe('/');
    expect(cleanPath(42)).toBe('/');
  });
});

describe('the time token', () => {
  it('ok after 3 seconds, fast before, bad when forged, from the future or older than 2 hours (review P2-3)', () => {
    expect(checkFormToken(tokenAgo(5), T0, 'sekret')).toBe('ok');
    expect(checkFormToken(tokenAgo(110 * 60), T0, 'sekret')).toBe('ok');
    expect(checkFormToken(tokenAgo(121 * 60), T0, 'sekret')).toBe('bad');
    expect(checkFormToken(tokenAgo(1), T0, 'sekret')).toBe('fast');
    expect(checkFormToken(tokenAgo(25 * 3600), T0, 'sekret')).toBe('bad');
    expect(checkFormToken(issueFormToken(T0 + 600_000, 'sekret'), T0, 'sekret')).toBe('bad');
    expect(checkFormToken(tokenAgo(5), T0, 'other')).toBe('bad');
    expect(checkFormToken(`${T0 - 5000}.${'0'.repeat(32)}`, T0, 'sekret')).toBe('bad');
    expect(checkFormToken(undefined, T0, 'sekret')).toBe('bad');
  });
});

describe('submitFeedback', () => {
  const deps = () => {
    const writes: Record<string, unknown>[] = [];
    const limits: string[] = [];
    return {
      writes,
      limits,
      d: {
        db: { from: () => ({ insert: (row: Record<string, unknown>) => (writes.push(row), Promise.resolve({ error: null })) }) },
        hit: async (l: { key: string }[]) => (limits.push(...l.map((x) => x.key.split(':').slice(0, 2).join(':'))), h.hit),
      },
    };
  };
  const now = Date.now();
  const fresh = () => issueFormToken(now - 10_000);
  it('a filled honeypot is thanked and nothing is stored or counted', async () => {
    const x = deps();
    expect(await submitFeedback(x.d, { fields: { website: 'http://spam', place: 'x', t: fresh() }, userId: null, ip: '1.2.3.4', now })).toEqual({ code: 'ok', stored: false });
    expect(x.writes).toEqual([]);
    expect(x.limits).toEqual([]);
  });
  it('too fast, no token, empty, then a good one stored with the per-IP limit (or per member)', async () => {
    const x = deps();
    expect((await submitFeedback(x.d, { fields: { place: 'x', t: issueFormToken(now - 1000) }, userId: null, ip: '1.2.3.4', now })).code).toBe('fast');
    expect((await submitFeedback(x.d, { fields: { place: 'x' }, userId: null, ip: '1.2.3.4', now })).code).toBe('failed');
    expect((await submitFeedback(x.d, { fields: { t: fresh() }, userId: null, ip: '1.2.3.4', now })).code).toBe('empty');
    expect(x.writes).toEqual([]);
    const ok = await submitFeedback(x.d, { fields: { t: fresh(), missing_trade: 'pool-spa', lang: 'es', page: '/es/check?zip=1', message: 'Hola', email: 'a@b.co' }, userId: null, ip: '1.2.3.4', now });
    expect(ok).toEqual({ code: 'ok', stored: true });
    expect(x.writes).toEqual([{ user_id: null, lang: 'es', page_path: '/es/check', missing_trade: 'pool-spa', missing_trade_other: null, app_choice: null, place: null, message: 'Hola', email: 'a@b.co' }]);
    expect(x.limits).toEqual(['feedback:ip']);
    await submitFeedback(x.d, { fields: { t: fresh(), place: 'x' }, userId: OWNER, ip: '1.2.3.4', now });
    expect(x.limits).toEqual(['feedback:ip', 'feedback:user']);
  });
  it('over the limit: limited, nothing stored', async () => {
    const x = deps();
    h.hit = 'limited';
    expect((await submitFeedback(x.d, { fields: { t: fresh(), place: 'x' }, userId: null, ip: '1.2.3.4', now })).code).toBe('limited');
    expect(x.writes).toEqual([]);
  });
});

describe('POST /api/site-feedback', () => {
  const route = () => import('@/app/api/site-feedback/route');
  const post = (body: string, type: string, headers: Record<string, string> = {}) =>
    new Request('https://localholler.com/api/site-feedback', { method: 'POST', body, headers: { 'content-type': type, origin: 'https://localholler.com', host: 'localholler.com', ...headers } });
  it('off: GET and POST are 404 and nothing is written', async () => {
    const { GET, POST } = await route();
    expect((await GET(new Request('https://localholler.com/api/site-feedback'))).status).toBe(404);
    expect((await POST(post('{}', 'application/json'))).status).toBe(404);
    expect(h.inserts).toEqual([]);
  });
  it('on: GET gives a token; JSON post stored with user id null', async () => {
    on();
    const { GET, POST } = await route();
    const got = (await (await GET(new Request('https://localholler.com/api/site-feedback?lang=es'))).json()) as { t: string; member: boolean; words: { lang: string; title: string } };
    expect(checkFormToken(got.t, Date.now() + 5000)).toBe('ok');
    expect(got.member).toBe(false);
    expect(got.words).toMatchObject({ lang: 'es', title: 'Díganos qué necesita' });
    h.user = { id: OWNER };
    expect(((await (await GET(new Request('https://localholler.com/api/site-feedback'))).json()) as { member: boolean }).member).toBe(true);
    h.user = null;
    const res = await POST(post(JSON.stringify({ t: issueFormToken(Date.now() - 10_000), app_choice: 'iphone', page: '/pricing' }), 'application/json'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toMatchObject({ table: 'holler_feedback', row: { app_choice: 'iphone', page_path: '/pricing', user_id: null } });
  });
  it('on: a signed-in member is linked by id and any typed email is dropped; a sign-in with no profile is signed out', async () => {
    on();
    const { POST } = await route();
    h.user = { id: OWNER };
    await POST(post(JSON.stringify({ t: issueFormToken(Date.now() - 10_000), place: 'Atlanta', email: 'x@y.co' }), 'application/json'));
    expect(h.inserts[0].row).toMatchObject({ user_id: OWNER, email: null });
    h.profile = false;
    await POST(post(JSON.stringify({ t: issueFormToken(Date.now() - 10_000), place: 'Atlanta', email: 'x@y.co' }), 'application/json'));
    expect(h.inserts[1].row).toMatchObject({ user_id: null, email: 'x@y.co' });
  });
  it('on: the no-JavaScript form posts and gets a page back: thank you, or the form again with the answers kept and a fresh token', async () => {
    on();
    const { POST } = await route();
    const good = new URLSearchParams({ t: issueFormToken(Date.now() - 10_000), message: 'Need snow removal', lang: 'en', page: '/pricing' });
    const r1 = await POST(post(good.toString(), 'application/x-www-form-urlencoded'));
    expect(r1.status).toBe(200);
    expect(r1.headers.get('content-type')).toContain('text/html');
    const t1 = await r1.text();
    expect(t1).toContain('Thank you. We read every answer.');
    expect(t1).toContain('href="/pricing"');
    const r2 = await POST(post(new URLSearchParams({ t: issueFormToken(Date.now() - 10_000), lang: 'es', place: '', email: 'bad<x>', message: 'x'.repeat(1001) }).toString(), 'application/x-www-form-urlencoded'));
    expect(r2.status).toBe(400);
    const t2 = await r2.text();
    expect(t2).toContain('<html lang="es">');
    expect(t2).toContain('El mensaje debe tener 1,000 caracteres o menos.');
    expect(t2).toContain('value="bad&lt;x&gt;"');
    expect(t2).toMatch(/name="t" value="\d{12,15}\.[0-9a-f]{32}"/);
    h.insertError = { message: 'relation "holler_feedback" does not exist' };
    const r3 = await POST(post(good.toString(), 'application/x-www-form-urlencoded'));
    expect(r3.status).toBe(503);
    expect(await r3.text()).toContain('Something went wrong and nothing was saved.');
  });
  it('on: another site is refused, other content types too, and the limit answers 429', async () => {
    on();
    const { POST } = await route();
    expect((await POST(post('{}', 'application/json', { origin: 'https://evil.test' }))).status).toBe(403);
    expect((await POST(post('x', 'text/plain'))).status).toBe(415);
    h.hit = 'limited';
    const r = await POST(post(JSON.stringify({ t: issueFormToken(Date.now() - 10_000), place: 'x' }), 'application/json'));
    expect(r.status).toBe(429);
    expect(h.inserts).toEqual([]);
  });
});

describe('the owner view', () => {
  it('the proxy rule: switch on and the configured owner only', () => {
    vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER);
    expect(ownerFeedbackPathAllowed(OWNER)).toBe(false);
    on();
    expect(ownerFeedbackPathAllowed(OWNER)).toBe(true);
    expect(ownerFeedbackPathAllowed(OWNER.toUpperCase())).toBe(true);
    expect(ownerFeedbackPathAllowed('99999999-2222-4333-8444-555555555555')).toBe(false);
    expect(ownerFeedbackPathAllowed(null)).toBe(false);
    vi.stubEnv('HOLLER_OWNER_USER_ID', '');
    expect(ownerFeedbackPathAllowed(OWNER)).toBe(false);
  });
  it('the server gate and page: 404 for anyone else, counts and latest answers for the owner', async () => {
    vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER);
    const { feedbackOwnerGate } = await import('@/lib/site-feedback/owner-gate');
    const { default: Page } = await import('@/app/app/owner/feedback/page');
    h.user = { id: OWNER };
    expect(await feedbackOwnerGate()).toEqual({ ok: false, reason: 'off' });
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    on();
    h.user = null;
    expect(await feedbackOwnerGate()).toEqual({ ok: false, reason: 'signed_out' });
    h.user = { id: '99999999-2222-4333-8444-555555555555' };
    expect(await feedbackOwnerGate()).toEqual({ ok: false, reason: 'not_owner' });
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    h.user = { id: OWNER };
    h.rows = [
      { id: 3, created_at: '2026-12-04T10:00:00.000Z', user_id: null, lang: 'en', page_path: '/check', missing_trade: 'pool-spa', missing_trade_other: null, app_choice: 'iphone', place: '60608', message: 'Pools please', email: 'a@b.co', handled_at: null },
      { id: 2, created_at: '2026-12-03T10:00:00.000Z', user_id: OWNER, lang: 'es', page_path: '/app', missing_trade: 'pool-spa', missing_trade_other: null, app_choice: 'android', place: null, message: null, email: null, handled_at: '2026-12-04T00:00:00.000Z' },
      { id: 1, created_at: '2026-12-02T10:00:00.000Z', user_id: null, lang: 'en', page_path: '/', missing_trade: 'other', missing_trade_other: 'Chimney sweep', app_choice: 'iphone', place: null, message: null, email: null, handled_at: null },
    ];
    expect(await feedbackOwnerGate()).toEqual({ ok: true, userId: OWNER });
    const html = renderToStaticMarkup((await Page()) as ReactElement);
    expect(html).toContain('3 answers, 2 not handled yet');
    expect(html).toMatch(/data-trade="pool-spa"[^>]*>[\s\S]*?2<\/span>/);
    expect(html).toContain('Chimney sweep');
    expect(html).toMatch(/data-app="iphone"[^>]*>[\s\S]*?2 \(67%\)/);
    expect(html).toContain('Pools please');
    expect(html.match(/Mark handled/g)).toHaveLength(2);
  });
  it('mark handled: owner only, once', async () => {
    vi.stubEnv('HOLLER_OWNER_USER_ID', OWNER);
    const { markHandledAction } = await import('@/app/app/owner/feedback/actions');
    const fd = new FormData();
    fd.set('id', '3');
    h.user = { id: OWNER };
    await markHandledAction(fd);
    expect(h.updates).toEqual([]);
    on();
    await markHandledAction(fd);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0].table).toBe('holler_feedback');
    expect(Object.keys(h.updates[0].row)).toEqual(['handled_at']);
    expect(h.updates[0].filters).toEqual(['eq:["id",3]', 'is:["handled_at",null]']);
  });
  it('summarize: missing trades ranked', () => {
    const rows = [{ missing_trade: 'hvac' }, { missing_trade: 'pool-spa' }, { missing_trade: 'pool-spa' }, { missing_trade: null }].map((r, i) => ({ id: i + 1, created_at: '', user_id: null, lang: 'en', page_path: '/', missing_trade_other: null, app_choice: null, place: null, message: null, email: null, handled_at: null, ...r })) as FeedbackListRow[];
    expect(summarizeFeedback(rows).trades.map((x) => [x.trade, x.n])).toEqual([['pool-spa', 2], ['hvac', 1]]);
  });
});

describe('health line and the yearly wipe', () => {
  it('"Feedback: N new (top missing trade: X)"', () => {
    expect(feedbackLineFrom([])).toBe('Feedback: 0 new (top missing trade: none)');
    expect(feedbackLineFrom([{ missing_trade: 'hvac' }, { missing_trade: 'pool-spa' }, { missing_trade: 'pool-spa' }, { missing_trade: null }])).toMatch(/^Feedback: 4 new \(top missing trade: Pool/);
  });
  it('the email prints it last in "Last 24 hours" only when attached', async () => {
    const { planHealth, renderHealthEmail } = await import('@/lib/email/health');
    const report = planHealth({ adapters: [], runs: [], counts: { newSignups24h: 0, activeSubscribers: 0, trialing: 0, usersEmailed24h: 0 }, now: new Date(T0) });
    expect(renderHealthEmail(report).text).not.toContain('Feedback:');
    report.feedbackLine = 'Feedback: 2 new (top missing trade: HVAC)';
    expect(renderHealthEmail(report).text).toMatch(/- Users emailed: 0\n- Feedback: 2 new \(top missing trade: HVAC\)\n$/);
  });
  it('the table check asks the REST API table list (a 200, never a failing query) and says no on any doubt', async () => {
    const { feedbackTableExists } = await import('@/lib/site-feedback/service');
    const calls: string[] = [];
    const f = (paths: Record<string, unknown>, ok = true) => (async (url: string) => (calls.push(url), { ok, json: async () => ({ paths }) })) as unknown as typeof fetch;
    expect(await feedbackTableExists({ url: 'https://x.supabase.co', key: 'k' }, f({ '/': {}, '/holler_signals': {} }))).toBe(false);
    expect(await feedbackTableExists({ url: 'https://x.supabase.co', key: 'k' }, f({ '/holler_feedback': {} }))).toBe(true);
    expect(await feedbackTableExists({ url: 'https://x.supabase.co', key: 'k' }, f({ '/holler_feedback': {} }, false))).toBe(false);
    expect(await feedbackTableExists({ url: '', key: 'k' }, f({ '/holler_feedback': {} }))).toBe(false);
    expect(calls).toEqual(['https://x.supabase.co/rest/v1/', 'https://x.supabase.co/rest/v1/', 'https://x.supabase.co/rest/v1/']);
  });
  it('the wipe is due at 04:xx UTC only, never dry; switch off: only once the table exists (before 0048 nothing is sent)', async () => {
    const { feedbackPurgeDue } = await import('@/lib/site-feedback/service');
    let asked = 0;
    const exists = (v: boolean) => async () => (asked++, v);
    const at4 = new Date('2026-12-04T04:03:00.000Z');
    expect(await feedbackPurgeDue({ dry: false, now: new Date('2026-12-04T05:03:00.000Z'), on: true, exists: exists(true) })).toBe(false);
    expect(await feedbackPurgeDue({ dry: true, now: at4, on: true, exists: exists(true) })).toBe(false);
    expect(asked).toBe(0);
    expect(await feedbackPurgeDue({ dry: false, now: at4, on: true, exists: exists(false) })).toBe(true);
    expect(asked).toBe(0);
    expect(await feedbackPurgeDue({ dry: false, now: at4, on: false, exists: exists(false) })).toBe(false);
    expect(await feedbackPurgeDue({ dry: false, now: at4, on: false, exists: exists(true) })).toBe(true);
    expect(asked).toBe(2);
  });
  it('wipes email and message older than 365 days and nothing else', async () => {
    const { createAdminClient } = await import('@/lib/supabase/admin');
    expect(await purgeOldFeedback(createAdminClient() as never, new Date(T0))).toBe(true);
    expect(h.updates).toEqual([{ table: 'holler_feedback', row: { email: null, message: null }, filters: ['lt:["created_at","2025-12-04T12:00:00.000Z"]', 'or:["email.not.is.null,message.not.is.null"]'] }]);
  });
});

describe('pages and the button', () => {
  it('proxy: /feedback and /es/feedback are the site 404 while off, served while on', async () => {
    const { NextRequest } = await import('next/server');
    const { proxy, config } = await import('@/proxy');
    expect(config.matcher).toEqual(expect.arrayContaining(['/feedback', '/es/feedback']));
    for (const p of ['/feedback', '/es/feedback']) {
      const r = await proxy(new NextRequest(`https://localholler.com${p}`));
      expect(r.status).toBe(404);
      expect(r.headers.get('x-middleware-rewrite')).toContain('/_holler-not-found');
      expect(r.headers.get('x-robots-tag')).toBe('noindex');
    }
    on();
    for (const p of ['/feedback', '/es/feedback']) {
      const r = await proxy(new NextRequest(`https://localholler.com${p}`));
      expect(r.status).toBe(200);
      expect(r.headers.get('x-middleware-rewrite')).toBeNull();
    }
  });
  it('/feedback works without JavaScript: one complete HTML page, a POST form, the referring path, a fresh token; noindex with the en/es pair', async () => {
    on();
    const { GET } = await import('@/app/feedback/route');
    const req = new Request('https://localholler.com/feedback', { headers: { referer: 'https://localholler.com/local/illinois/chicago-il?x=1', host: 'localholler.com' } });
    const res = await GET(req);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/^<!doctype html><html lang="en">/);
    expect(html).not.toContain('<script');
    expect(html).toContain('<form method="post" action="/api/site-feedback">');
    expect(html).toContain('name="page" value="/local/illinois/chicago-il"');
    expect(html).toMatch(/name="t" value="\d{12,15}\.[0-9a-f]{32}"/);
    expect(html).toContain('name="website"');
    expect(html).toContain('name="email"');
    expect(html).toContain('<option value="other">Other</option>');
    expect(html).toContain('<meta name="robots" content="noindex, follow">');
    expect(html).toContain('<link rel="canonical" href="/feedback">');
    expect(html).toContain('<link rel="alternate" hreflang="es" href="/es/feedback">');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    h.user = { id: OWNER };
    const es = await (await (await import('@/app/es/feedback/route')).GET(new Request('https://localholler.com/es/feedback'))).text();
    expect(es).toContain('<html lang="es">');
    expect(es).toContain('Díganos qué necesita');
    expect(es).not.toContain('name="email"');
    expect(es).toContain('name="page" value="/es/feedback"');
  });
  it('off: /feedback and /es/feedback are a 404 backstop', async () => {
    expect((await (await import('@/app/feedback/route')).GET(new Request('https://localholler.com/feedback'))).status).toBe(404);
    expect((await (await import('@/app/es/feedback/route')).GET(new Request('https://localholler.com/es/feedback'))).status).toBe(404);
  });
  it('the button in the server HTML: an in-flow link to the form page (no JavaScript needed, covers nothing); Spanish on /es; none on the form page', async () => {
    const { FeedbackWidget } = await import('@/components/feedback/feedback-widget');
    const { feedbackLabels } = await import('@/lib/site-feedback/words');
    const labels = { en: feedbackLabels('en'), es: feedbackLabels('es') };
    h.path = '/pricing';
    const en = renderToStaticMarkup(createElement(FeedbackWidget, { labels }));
    expect(en).toMatch(/^<div class="flex justify-end px-3 py-3 print:hidden"><a href="\/feedback" class="[^"]*">Feedback<\/a><\/div>$/);
    expect(en).not.toContain('fixed');
    h.path = '/es/check';
    const es = renderToStaticMarkup(createElement(FeedbackWidget, { labels }));
    expect(es).toContain('href="/es/feedback"');
    expect(es).toContain('>Comentarios</a>');
    h.path = '/feedback';
    expect(renderToStaticMarkup(createElement(FeedbackWidget, { labels }))).toBe('');
  });
  it('the dialog form: every field, no email field in the member app', async () => {
    const { FeedbackFields } = await import('@/components/feedback/feedback-fields');
    const out = renderToStaticMarkup(createElement(FeedbackFields, { words: feedbackWords('en'), member: false, idPrefix: 'fbd', page: '/pricing', token: 'tok' }));
    for (const n of ['missing_trade', 'missing_trade_other', 'app_choice', 'place', 'message', 'email', 'website', 't', 'lang', 'page']) expect(out).toContain(`name="${n}"`);
    expect(out).toContain('maxLength="1000"');
    expect(renderToStaticMarkup(createElement(FeedbackFields, { words: feedbackWords('en'), member: true, idPrefix: 'fbd', page: '/app', token: null }))).not.toContain('name="email"');
  });
  it('root layout: the button only while on', async () => {
    const { default: RootLayout } = await import('@/app/layout');
    const off = renderToStaticMarkup(createElement(RootLayout, null, createElement('p', null, 'x')));
    expect(off).not.toContain('Feedback');
    on();
    h.path = '/';
    const onHtml = renderToStaticMarkup(createElement(RootLayout, null, createElement('p', null, 'x')));
    expect(onHtml).toContain('>Feedback</a>');
  });
  it('privacy: one sentence in English and Spanish while on', async () => {
    const { default: Privacy } = await import('@/app/privacy/page');
    expect(renderToStaticMarkup(createElement(Privacy))).not.toContain('feedback form');
    on();
    const html = renderToStaticMarkup(createElement(Privacy));
    expect(html).toContain('We delete the email and the message after 365 days.');
    expect(html).toContain('<p lang="es">El formulario de comentarios guarda');
  });
});

describe('migration 0048', () => {
  const sql = readFileSync('supabase/migrations/0048_holler_feedback.sql', 'utf8');
  it('service role only: RLS on, no policy, revoked from anon and authenticated', () => {
    expect(sql).toContain('alter table public.holler_feedback enable row level security;');
    expect(sql).toContain('revoke all on table public.holler_feedback from public, anon, authenticated;');
    expect(sql).not.toMatch(/create policy/i);
    expect(sql).not.toMatch(/grant [^;]* to (anon|authenticated)/i);
  });
  it('has exactly the columns the brief lists, and only holler_ objects', () => {
    const cols = [...sql.matchAll(/^ {2}([a-z_]+) (?:bigserial|timestamptz|uuid|text)/gm)].map((m) => m[1]);
    expect(cols).toEqual(['id', 'created_at', 'user_id', 'lang', 'page_path', 'missing_trade', 'missing_trade_other', 'app_choice', 'place', 'message', 'email', 'handled_at']);
    for (const m of sql.matchAll(/(?:create|alter|drop) (?:table|index|function|trigger|or replace function)(?: if (?:not )?exists)? (?:public\.)?([a-z_]+)/gi)) expect(m[1].startsWith('holler_'), m[0]).toBe(true);
    expect(sql).not.toContain('—');
  });
});
