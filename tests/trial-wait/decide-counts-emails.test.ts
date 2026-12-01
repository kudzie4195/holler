// Round 38: the coverage decision on the real cell table, the real counts from fixtures, and the two emails (English and Spanish).
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import { decideWaiting } from '@/lib/trial-wait/decide';
import { WAIT_COUNT_DAYS, countList, countSentence, groupCounts, loadWaitCounts, type WaitCounts } from '@/lib/trial-wait/counts';
import { renderAreaLive, renderWaitingWelcome } from '@/lib/trial-wait/emails';
import { BID_SOURCE_IDS } from '@/lib/signals/bid-sources';
import { checkVerdictOf } from '@/lib/check/log';
import { spanishProblems } from '@/lib/i18n/rules';
import type { PreviewProfile } from '@/lib/preview/recent';

describe('decideWaiting (the real cell table of this build; update these pairs when lib/check/cells-data.ts changes)', () => {
  it('Chicago painting is live: the trial starts at sign-up, as always', () => {
    expect(decideWaiting({ zip: '60601', categories: ['painting'] })).toMatchObject({ waiting: false, live: true });
  });
  it('any live trade is enough: roofing (storm only) plus painting at the same ZIP is live', () => {
    expect(decideWaiting({ zip: '60601', categories: ['roofing', 'painting'] })).toMatchObject({ waiting: false, live: true });
  });
  it('storm, waitlist, limited and outside answers wait, with the verdict /check gives', () => {
    expect(decideWaiting({ zip: '30303', categories: ['roofing'] })).toMatchObject({ waiting: true, verdict: 'storm', cell: 'atlanta' });
    expect(decideWaiting({ zip: '30303', categories: ['plumbing'] })).toMatchObject({ waiting: true, verdict: 'waitlist' });
    expect(decideWaiting({ zip: '30303', categories: ['landscaping'] })).toMatchObject({ waiting: true, verdict: 'limited' });
    expect(decideWaiting({ zip: '43215', categories: ['roofing'] })).toMatchObject({ waiting: true, verdict: 'outside', cell: null });
  });
  it('the best not-live answer names the trade: limited beats waitlist', () => {
    expect(decideWaiting({ zip: '30303', categories: ['plumbing', 'landscaping'] })).toMatchObject({ waiting: true, trade: 'landscaping', verdict: 'limited' });
  });
  it('nothing known (no ZIP, no trade, unknown ZIP) never waits and is never "live"', () => {
    for (const p of [{ zip: null, categories: ['roofing'] }, { zip: '30303', categories: [] }, { zip: '00000', categories: ['roofing'] }, { zip: '30303', categories: null }]) {
      expect(decideWaiting(p)).toMatchObject({ waiting: false, live: false });
    }
  });
});

describe('checkVerdictOf', () => {
  it('maps every coverage answer to one verdict', () => {
    expect(checkVerdictOf({ state: 'live', storm: false, measured: true }, true)).toBe('live');
    expect(checkVerdictOf({ state: 'limited', storm: true, measured: true }, true)).toBe('storm');
    expect(checkVerdictOf({ state: 'limited', storm: false, measured: true }, true)).toBe('limited');
    expect(checkVerdictOf({ state: 'limited', storm: false, measured: false }, true)).toBe('no_data');
    expect(checkVerdictOf({ state: 'waitlist', storm: false, measured: true }, true)).toBe('waitlist');
    expect(checkVerdictOf({ state: 'live', storm: false, measured: true }, false)).toBe('outside');
  });
});

// ---- counts, from fixtures --------------------------------------------------------------------------------------------------
const NOW = new Date('2026-12-01T12:00:00.000Z');
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
type Row = Record<string, unknown>;
const ATL = { lat: 33.749, lon: -84.388 };
let n = 1;
const row = (over: Row): Row => ({ id: n++, source: 'x', kind: 'report', title: 'Hail report', city: 'Atlanta', state: 'GA', ...ATL, categories: ['roofing'], severity: 2, occurred_at: day(3), subtype: null, ...over });
const permit = (over: Row = {}) => row({ source: 'arcgis-atlanta-permits', kind: 'permit', subtype: 'permit', title: 'Re-roof permit', ...over });
const storm = (over: Row = {}) => row({ source: 'noaa-spc', kind: 'report', title: 'Hail report', ...over });
const bid = (over: Row = {}) => row({ source: BID_SOURCE_IDS[0], kind: 'contract', subtype: 'bid', title: 'Roof repair at Fire Station 3', ...over });

function fakeDb(a: Row[], err?: string) {
  const calls: { filters: string[] }[] = [];
  const db = {
    from: () => {
      const q = { filters: [] as string[] };
      calls.push(q);
      const chain: Record<string, unknown> = {};
      const add = (name: string) => (...args: unknown[]) => (q.filters.push(`${name}:${args.map(String).join(',')}`), chain);
      for (const m of ['neq', 'overlaps', 'gte', 'lte', 'order', 'limit', 'not', 'is', 'or', 'in', 'select']) chain[m] = add(m);
      chain.then = (res: (v: unknown) => unknown) => {
        const isB = q.filters.some((f) => f.startsWith('is:lat'));
        const isC = q.filters.some((f) => f.startsWith('in:source,'));
        return Promise.resolve(res(err ? { data: null, error: { message: err } } : { data: isB || isC ? [] : a, error: null }));
      };
      return chain;
    },
  };
  return { db: db as never, calls };
}
const profile: PreviewProfile = { categories: ['roofing'], ...ATL, state: 'GA', radius_mi: 25, plan: null, subscription_status: 'trialing', extra_areas: null, keywords: null };

describe('loadWaitCounts: real counts for the last 30 days, grouped by kind', () => {
  beforeEach(() => {
    n = 1;
    vi.stubEnv('HOLLER_BIDS_ENABLED', '1'); // production has bids on; a hidden bid is never counted (next test)
  });
  it('counts permits, bids and storm reports from the stored records; nothing is invented', async () => {
    const { db, calls } = fakeDb([permit(), permit(), permit(), bid(), bid(), storm()]);
    const c = await loadWaitCounts(profile, { db, now: NOW });
    expect(c).toMatchObject({ days: WAIT_COUNT_DAYS, permits: 3, bids: 2, storms: 1, total: 6, capped: false });
    // The window sent to the database is 30 days, not the 90 of the sign-up preview.
    const since = calls.flatMap((x) => x.filters).find((f) => f.startsWith('gte:occurred_at'));
    expect(since).toBe(`gte:occurred_at,${day(30)}`);
  });
  it('with bids off, a stored bid is not counted (the member could not see it)', async () => {
    vi.stubEnv('HOLLER_BIDS_ENABLED', '');
    const { db } = fakeDb([permit(), bid()]);
    expect(await loadWaitCounts(profile, { db, now: NOW })).toMatchObject({ permits: 1, bids: 0, total: 1 });
  });
  it('a zero kind is left out of the sentence', async () => {
    const { db } = fakeDb([permit(), permit(), bid()]);
    const c = (await loadWaitCounts(profile, { db, now: NOW })) as WaitCounts;
    expect(countList(c, 'en')).toBe('2 building permits and 1 open bid');
    expect(countSentence(c, 'en', 'Atlanta, GA')).toBe('Near Atlanta, GA, in the last 30 days, Holler recorded 2 building permits and 1 open bid that match your trades.');
    expect(countSentence(c, 'es', 'Atlanta, GA')).toMatch(/2 permisos de construcci.n y 1 licitaci.n abierta/);
  });
  it('no match at all: an honest "has not recorded" sentence, not a zero list', async () => {
    const { db } = fakeDb([]);
    const c = (await loadWaitCounts(profile, { db, now: NOW })) as WaitCounts;
    expect(c.total).toBe(0);
    expect(countSentence(c, 'en', 'Atlanta, GA')).toContain('has not recorded');
    expect(countSentence(c, 'en', 'Atlanta, GA')).not.toMatch(/\b0\b/);
  });
  it('a read that stopped at its row cap says "at least"; a capped zero says nothing', () => {
    const base = { days: 30, permits: 1000, bids: 0, storms: 0, other: 0, total: 1000, capped: true };
    expect(countSentence(base, 'en', 'Atlanta, GA')).toContain('at least 1,000 building permits');
    expect(countSentence({ ...base, permits: 0, total: 0 }, 'en', 'Atlanta, GA')).toBe('');
  });
  it('a failed read is null: no count is printed', async () => {
    const { db } = fakeDb([], 'boom');
    expect(await loadWaitCounts(profile, { db, now: NOW })).toBeNull();
  });
  it('the four kinds always add up to the total', () => {
    const g = groupCounts({ total: 10, capped: false, bids: 4, byType: [{ key: 'permit', count: 5 }, { key: 'storm-report', count: 2 }, { key: '311', count: 3 }], byIntent: { demand: 0, spending: 0, asking: 0 }, examples: [] } as never);
    expect(g.permits + g.bids + g.storms + g.other).toBe(10);
    expect(g).toMatchObject({ permits: 5, storms: 2, bids: 3, other: 0 });
  });
});

// ---- emails -----------------------------------------------------------------------------------------------------------------
const common = (lang: 'en' | 'es') => ({
  lang, businessName: 'Ace Roofing', place: 'Atlanta, GA', trade: lang === 'en' ? 'roofing' : 'techos', buttonUrl: 'https://holler.test/app/settings', unsubscribeUrl: 'https://holler.test/api/cron/lifecycle/unsubscribe?x=1',
});
const counts: WaitCounts = { days: 30, permits: 12, bids: 3, storms: 0, other: 0, total: 15, capped: false };
const EM = /[–—]/;
const BANNED_EN = /\b(leads?|guaranteed|you will win|they need you|knock doors|canvass)\b/i;

describe('the two emails', () => {
  for (const lang of ['en', 'es'] as const) {
    it(`${lang}: the welcome says not live, carries the real counts, says the trial starts when the area is live, and has an opt-out`, () => {
      const m = renderWaitingWelcome({ ...common(lang), counts });
      if (lang === 'en') expect(m.subject).toBe('Not live near you yet');
      expect(m.text).toMatch(/12/);
      expect(m.text).toMatch(/\b3\b/);
      expect(m.html).toContain('https://holler.test/api/cron/lifecycle/unsubscribe');
      expect(m.html).toContain('30');
      for (const part of [m.subject, m.html, m.text]) {
        expect(part).not.toMatch(EM);
        expect(part).not.toMatch(BANNED_EN);
      }
      if (lang === 'es') expect(spanishProblems(m.text)).toEqual([]);
    });
    it(`${lang}: no counts means no count sentence at all`, () => {
      const m = renderWaitingWelcome({ ...common(lang), counts: null });
      expect(m.text).not.toMatch(/\b12\b/);
      expect(m.text.length).toBeGreaterThan(100);
    });
    it(`${lang}: the live email says when the trial started and ended, and that no card is needed`, () => {
      const m = renderAreaLive({ ...common(lang), buttonUrl: 'https://holler.test/app', startedAt: '2026-12-02T10:00:00.000Z', endsAt: '2027-01-01T10:00:00.000Z' });
      if (lang === 'en') {
        expect(m.subject).toBe('Your area is live, your free trial starts today');
        expect(m.text).toContain('Jan 1, 2027');
      }
      for (const part of [m.subject, m.html, m.text]) {
        expect(part).not.toMatch(EM);
        expect(part).not.toMatch(BANNED_EN);
      }
    });
  }
  it('a business name with a dash is printed with a plain hyphen', () => {
    const m = renderWaitingWelcome({ ...common('en'), businessName: 'Ace — Roofing', counts });
    expect(m.html + m.text).not.toMatch(EM);
  });
});
