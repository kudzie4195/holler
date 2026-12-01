// Round 40 (HOLLER_WEEKLY_RECAP): the Monday recap: when it is due, what it picks, how it renders, the run through the notify route, and the
// signed one-tap links (GET never writes, POST writes; off is 404).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFixtures, PROFILES, runNotify, type ScenarioProfile } from './r40-harness';
import { recapCounts, recapDue, recapPicks, renderRecap, streetOf, type RecapRow } from '@/lib/email/weekly-recap';
import { recapLink, signRecapToken, verifyRecapToken, RECAP_ACTIONS } from '@/lib/email/recap-token';
import { signUnsubscribeToken, signVerifyToken } from '@/lib/email/token';
import type { DigestItem } from '@/lib/email/templates';
import { spanishProblems } from '@/lib/i18n/rules';

vi.mock('server-only', () => ({}));

const fx = loadFixtures();
// Monday Dec 7 2026, 13:20 UTC: 7:20am in Austin (Chicago time), 8:20am in Marietta (New York time).
const MONDAY = '2026-12-07T13:20:00.000Z';
const member = (p: ScenarioProfile, over: Partial<ScenarioProfile> = {}): ScenarioProfile => ({ ...p, created_at: '2026-11-20T00:00:00Z', last_notified_at: '2026-12-04T15:00:00Z', alert_mode: null, last_recap_at: null, ...over });
const ON = { HOLLER_WEEKLY_RECAP: '1' };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function row(id: number, over: Partial<DigestItem>, jobValue: number | null = null): RecapRow {
  return { matchId: id, signalId: id, jobValue, item: { kind: 'permit', source: 'socrata-austin-permits', subtype: 'permit', title: 'New construction permit in Austin', summary: null, place: 'Austin, TX', occurredAt: MONDAY, label: 'coming_soon', ...over } };
}

describe('when the recap is due', () => {
  const now = new Date(MONDAY);
  it('Monday 7am to before noon on the member clock, once per local week', () => {
    expect(recapDue(now, 'America/Chicago', null)).toBe(true); // 7:20
    expect(recapDue(new Date('2026-12-07T12:59:00Z'), 'America/Chicago', null)).toBe(false); // 6:59
    expect(recapDue(new Date('2026-12-07T18:00:00Z'), 'America/Chicago', null)).toBe(false); // noon
    expect(recapDue(new Date('2026-12-08T13:20:00Z'), 'America/Chicago', null)).toBe(false); // Tuesday
    expect(recapDue(now, 'America/Chicago', '2026-12-07T13:07:00Z')).toBe(false); // already ran this morning
    expect(recapDue(now, 'America/Chicago', '2026-11-30T13:07:00Z')).toBe(true); // last week
  });
  it('DST: the Monday after spring forward, 7am CDT is 12:00 UTC', () => {
    expect(recapDue(new Date('2026-03-09T12:05:00Z'), 'America/Chicago', null)).toBe(true);
    expect(recapDue(new Date('2026-03-09T11:55:00Z'), 'America/Chicago', null)).toBe(false);
  });
  it('Sunday 11pm UTC is already Monday morning in nowhere in the US: not due', () => {
    expect(recapDue(new Date('2026-12-06T23:00:00Z'), 'America/New_York', null)).toBe(false);
  });
});

describe('recap selection', () => {
  const app = 'https://h.test/app';
  it('picks the largest listed job value, two or more on one street, and the door-hanger blocks', () => {
    const rows: RecapRow[] = [
      row(1, { summary: 'Building Permit | New | $15,000 job value | 1601 W 10TH ST' }, 15_000),
      row(2, { summary: 'Building Permit | New | $4,000,000 job value | 1717 E ANDERSON LN' }, 4_000_000),
      row(3, { summary: 'Building Permit | New | Residential | 4146 WESTLAKE DR' }),
      row(4, { summary: 'Building Permit | New | Residential | 2015 WESTLAKE DR' }),
      row(5, { kind: 'civic', source: 'socrata-austin-violations', subtype: 'violation', title: 'Code violation in Austin: trash or debris and overgrown yard', summary: 'Pending | 8900 block of SCHICK ROAD' }),
      row(6, { kind: 'civic', source: 'socrata-austin-violations', subtype: 'violation', title: 'Code violation in Austin: trash or debris and overgrown yard', summary: 'Pending | 3500 block of MC NEIL DRIVE' }),
    ];
    const picks = recapPicks(rows, app, 'en');
    expect(picks.map((p) => p.kind)).toEqual(['value', 'street', 'blocks']);
    expect(picks[0].title).toBe('1717 E Anderson Ln, Austin · $4,000,000');
    expect(picks[0].href).toBe('https://h.test/app#card-2');
    expect(picks[1].title).toBe('Westlake Dr: 2 building permits');
    expect(picks[1].rows).toEqual([3, 4]);
    expect(picks[2].title).toBe('Code violations on 2 blocks');
    expect(picks[2].body).toContain('8900 block of Schick Road · 3500 block of Mc Neil Drive.');
    expect(picks[2].href).toBe('https://h.test/app/lists/door-hanger');
    expect(recapCounts(rows)).toEqual([{ group: 'permit', count: 4 }, { group: 'violation', count: 2 }]);
  });
  it('picks only what the data holds: no value, no shared street, no block gives no pick', () => {
    expect(recapPicks([row(1, { summary: 'Building Permit | New | Residential | 1601 W 10TH ST' })], app, 'en')).toEqual([]);
  });
  it('reads a street from an address or a block, never from a bare place', () => {
    expect(streetOf({ text: '1601 W 10TH ST', kind: 'address' })).toBe('W 10TH ST');
    expect(streetOf({ text: '8900 block of SCHICK ROAD', kind: 'block' })).toBe('SCHICK ROAD');
    expect(streetOf({ text: 'Gwinnett County', kind: 'place' })).toBeNull();
  });
});

describe('recap render', () => {
  const rows: RecapRow[] = [row(1, { summary: 'Building Permit | New | $15,000 job value | 1601 W 10TH ST', contact: { name: 'Ontivity LLC', role: 'Named on this permit' } }, 15_000)];
  const links = Object.fromEntries(RECAP_ACTIONS.map((a) => [a, `https://h.test/api/alerts/recap?t=T&a=${a}`])) as Parameters<typeof renderRecap>[0]['links'];
  const base = { businessName: 'X', rows, appUrl: 'https://h.test/app', unsubscribeUrl: 'https://h.test/u', links, now: new Date(MONDAY), homePlace: '78701', week: 2, trialDay: 14, trialDays: 30, recapOnly: false };
  it('English: counts, picks, one-tap feedback, recap-only link, trial day; no pixel', () => {
    const m = renderRecap(base);
    expect(m.subject).toBe('Your week near 78701: 1 to start with');
    expect(m.text).toContain('MONDAY RECAP · WEEK 2');
    expect(m.text).toContain('Largest job value listed on a permit\n1601 W 10th St, Austin · $15,000\nContact: Ontivity LLC (Named on this permit)');
    expect(m.text).toContain('Yes, a job: https://h.test/api/alerts/recap?t=T&a=job');
    expect(m.text).toContain('Switch to recap only: https://h.test/api/alerts/recap?t=T&a=recap_only');
    expect(m.text).toContain('Trial day 14 of 30.');
    expect(m.html).not.toMatch(/<img(?![^>]*email-mark)/);
  });
  it('a recap-only member is offered every alert again', () => {
    const m = renderRecap({ ...base, recapOnly: true });
    expect(m.text).toContain('Get every alert again: https://h.test/api/alerts/recap?t=T&a=instant');
    expect(m.text).not.toContain('Switch to recap only');
  });
  it('Spanish twin', () => {
    const m = renderRecap({ ...base, lang: 'es' });
    expect(m.subject).toBe('Su semana cerca de 78701: 1 para empezar');
    expect(m.text).toContain('RESUMEN DEL LUNES · SEMANA 2');
    expect(spanishProblems(m.text.replace(/New construction permit in Austin/g, ''))).toEqual([]);
  });
});

describe('recap through the notify route', () => {
  it('off: no recap read, no recap JSON', async () => {
    const log = await runNotify({ matches: [], profiles: [member(PROFILES.b)], now: MONDAY, recapMatches: fx.b });
    expect(log.reads.some((r) => r.includes('last_recap_at'))).toBe(false);
    expect(log.json.recap).toBeUndefined();
    expect(log.emails).toHaveLength(0);
  });

  it('before migration 0045: not_ready, nothing sent, nothing stamped', async () => {
    const log = await runNotify({ matches: [], profiles: [member(PROFILES.b)], now: MONDAY, env: ON, recapMatches: fx.b, failColumns: /last_recap_at|alert_mode/ });
    expect(log.json.recap).toMatchObject({ error: 'not_ready', sent: 0 });
    expect(log.emails).toHaveLength(0);
    expect(log.writes).toEqual([]);
  });

  it('Monday 7:20am in Austin: sent once, stamped, signed links, unsubscribe headers', async () => {
    const log = await runNotify({ matches: [], profiles: [member(PROFILES.d)], now: MONDAY, env: ON, recapMatches: [...fx.d, ...fx.b.map((m) => ({ ...m, id: m.id + 500 }))], contacts: fx.contacts });
    expect(log.json.recap).toMatchObject({ due: 1, sent: 1 });
    expect(log.emails).toHaveLength(1);
    const e = log.emails[0];
    expect(e.subject).toBe('Your week near 78701: 3 to start with');
    expect(e.text).toContain('25 building permits · 14 code violations');
    expect(e.text).toContain('1717 E Anderson Ln, Austin · $4,000,000');
    expect(e.headers?.['List-Unsubscribe']).toMatch(/^<https:\/\/localholler\.com\/api\/cron\/notify\/unsubscribe\?t=/);
    expect(log.writes.filter((w) => w.includes('last_recap_at'))).toHaveLength(1);
    const link = /Yes, a job: (\S+)/.exec(e.text)![1];
    const tok = decodeURIComponent(new URL(link).searchParams.get('t')!);
    expect(verifyRecapToken(tok, 'job', 's3cret', Date.parse(MONDAY))).toEqual({ userId: 'd', weekOf: '2026-12-07' });
    expect(verifyRecapToken(tok, 'recap_only', 's3cret', Date.parse(MONDAY))).toBeNull();
  });

  it('not due: Marietta at 8:20am but the recap already ran this morning; an account under 7 days old; Tuesday', async () => {
    const stamped = await runNotify({ matches: [], profiles: [member(PROFILES.a, { last_recap_at: '2026-12-07T13:07:00Z' })], now: MONDAY, env: ON, recapMatches: fx.a });
    expect(stamped.json.recap).toMatchObject({ due: 0, sent: 0 });
    const young = await runNotify({ matches: [], profiles: [member(PROFILES.a, { created_at: '2026-12-03T00:00:00Z' })], now: MONDAY, env: ON, recapMatches: fx.a });
    expect(young.json.recap).toMatchObject({ due: 0 });
    const tuesday = await runNotify({ matches: [], profiles: [member(PROFILES.a)], now: '2026-12-08T13:20:00.000Z', env: ON, recapMatches: fx.a });
    expect(tuesday.json.recap).toMatchObject({ due: 0 });
  });

  it('a week with no alert-worthy match: nothing sent, stamped so the week is not read again', async () => {
    const log = await runNotify({ matches: [], profiles: [member(PROFILES.a)], now: MONDAY, env: ON, recapMatches: [fx.a[2]] });
    expect(log.json.recap).toMatchObject({ due: 1, sent: 0, skipped_empty: 1 });
    expect(log.writes.filter((w) => w.includes('last_recap_at'))).toHaveLength(1);
  });

  it('"recap only": the member gets no alert email; matches are marked notified without one', async () => {
    const log = await runNotify({ matches: fx.b, profiles: [member(PROFILES.b, { alert_mode: 'recap_only', last_notified_at: null })], now: '2026-12-01T12:20:00.000Z', env: ON });
    expect(log.emails).toHaveLength(0);
    expect(log.json.recap_only).toEqual({ members: 1, matches_marked: 14 });
  });

  it('"recap only" is ignored while the recap switch is off (no read of alert_mode)', async () => {
    const log = await runNotify({ matches: fx.b, profiles: [member(PROFILES.b, { alert_mode: 'recap_only', last_notified_at: null })], now: '2026-12-01T12:20:00.000Z' });
    expect(log.emails).toHaveLength(1);
    expect(log.reads.some((r) => r.includes('alert_mode'))).toBe(false);
  });
});

describe('signed links', () => {
  const now = Date.parse(MONDAY);
  it('each action has its own purpose; unsubscribe and verify tokens never pass; expiry holds', () => {
    const job = signRecapToken('job', 'u1', 'sec', now);
    expect(verifyRecapToken(job, 'job', 'sec', now)?.userId).toBe('u1');
    for (const a of ['quote', 'not_yet', 'recap_only', 'instant'] as const) expect(verifyRecapToken(job, a, 'sec', now)).toBeNull();
    expect(verifyRecapToken(job, 'job', 'other', now)).toBeNull();
    expect(verifyRecapToken(job, 'job', 'sec', now + 15 * 86_400_000)).toBeNull();
    expect(verifyRecapToken(signUnsubscribeToken('u1', 'sec'), 'job', 'sec', now)).toBeNull();
    expect(verifyRecapToken(signVerifyToken('u1', 'sec', now), 'job', 'sec', now)).toBeNull();
    const mode = signRecapToken('recap_only', 'u1', 'sec', now);
    expect(verifyRecapToken(mode, 'recap_only', 'sec', now + 59 * 86_400_000)?.userId).toBe('u1');
    expect(recapLink('https://h.test/', 'quote', 'u1', 'sec', new Date(now))).toMatch(/^https:\/\/h\.test\/api\/alerts\/recap\?t=[^&]+&a=quote$/);
  });
});

describe('the link route app/api/alerts/recap', () => {
  async function load(writes: string[], opts: { failTable?: boolean } = {}) {
    vi.resetModules();
    vi.stubEnv('CRON_SECRET', 'sec');
    vi.doMock('@/lib/supabase/admin', () => ({
      createAdminClient: () => ({
        from(table: string) {
          const q: Record<string, unknown> = {};
          q.select = () => q;
          q.eq = () => q;
          q.limit = () => Promise.resolve({ data: [{ language: 'en' }], error: null });
          q.update = (patch: unknown) => ({ eq: (_c: string, id: string) => (writes.push(`${table} update ${JSON.stringify(patch)} ${id}`), Promise.resolve({ error: opts.failTable ? { code: '42703', message: 'column alert_mode does not exist' } : null })) });
          q.upsert = (row: unknown, o: unknown) => (writes.push(`${table} upsert ${JSON.stringify(row)} ${JSON.stringify(o)}`), Promise.resolve({ error: opts.failTable ? { code: '42P01', message: 'relation does not exist' } : null }));
          return q;
        },
      }),
    }));
    return import('@/app/api/alerts/recap/route');
  }
  const url = (a: string, tok: string) => `https://h.test/api/alerts/recap?t=${encodeURIComponent(tok)}&a=${a}`;

  it('off: 404 on GET and POST, nothing written', async () => {
    const writes: string[] = [];
    const r = await load(writes);
    const tok = signRecapToken('job', 'u1', 'sec', Date.now());
    expect((await r.GET(new Request(url('job', tok)))).status).toBe(404);
    expect((await r.POST(new Request(url('job', tok), { method: 'POST' }))).status).toBe(404);
    expect(writes).toEqual([]);
  });

  it('on: GET shows a confirm form and writes nothing; POST saves one row per member and week', async () => {
    vi.stubEnv('HOLLER_WEEKLY_RECAP', '1');
    const writes: string[] = [];
    const r = await load(writes);
    const tok = signRecapToken('quote', 'u1', 'sec', Date.parse('2026-12-07T13:20:00Z'));
    const g = await r.GET(new Request(url('quote', tok)));
    expect(g.status).toBe(200);
    const page = await g.text();
    expect(page).toContain('You picked: A quote.');
    expect(page).toContain('method="POST"');
    expect(writes).toEqual([]);
    const form = new FormData();
    form.set('t', tok);
    form.set('a', 'quote');
    const p = await r.POST(new Request('https://h.test/api/alerts/recap', { method: 'POST', body: form }));
    expect(p.status).toBe(200);
    expect(writes).toEqual(['holler_recap_feedback upsert {"user_id":"u1","week_of":"2026-12-07","answer":"quote"} {"onConflict":"user_id,week_of"}']);
  });

  it('on: recap only and back', async () => {
    vi.stubEnv('HOLLER_WEEKLY_RECAP', '1');
    const writes: string[] = [];
    const r = await load(writes);
    for (const [a, v] of [['recap_only', '"recap_only"'], ['instant', 'null']] as const) {
      const form = new FormData();
      form.set('t', signRecapToken(a, 'u1', 'sec', Date.now()));
      form.set('a', a);
      expect((await r.POST(new Request('https://h.test/api/alerts/recap', { method: 'POST', body: form }))).status).toBe(200);
      expect(writes.pop()).toBe(`holler_profiles update {"alert_mode":${v}} u1`);
    }
  });

  it('on: a token for another action, or a forged one, writes nothing', async () => {
    vi.stubEnv('HOLLER_WEEKLY_RECAP', '1');
    const writes: string[] = [];
    const r = await load(writes);
    const form = new FormData();
    form.set('t', signRecapToken('job', 'u1', 'sec', Date.now()));
    form.set('a', 'recap_only');
    expect((await r.POST(new Request('https://h.test/api/alerts/recap', { method: 'POST', body: form }))).status).toBe(400);
    const forged = new FormData();
    forged.set('t', signRecapToken('job', 'u1', 'wrong', Date.now()));
    forged.set('a', 'job');
    expect((await r.POST(new Request('https://h.test/api/alerts/recap', { method: 'POST', body: forged }))).status).toBe(400);
    expect(writes).toEqual([]);
  });

  it('on, before migration 0045: the page says nothing was saved (503)', async () => {
    vi.stubEnv('HOLLER_WEEKLY_RECAP', '1');
    const writes: string[] = [];
    const r = await load(writes, { failTable: true });
    const form = new FormData();
    form.set('t', signRecapToken('not_yet', 'u1', 'sec', Date.now()));
    form.set('a', 'not_yet');
    const res = await r.POST(new Request('https://h.test/api/alerts/recap', { method: 'POST', body: form }));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('Nothing was saved');
  });
});
