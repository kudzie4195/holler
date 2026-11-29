/**
 * Round 35, second review of PR 30 (HOLLER_PW_RULES_ENABLED), the findings it said to fix before the switch is turned on. The fixtures are the
 * reviewer's own files (fixtures/pw-review2-probes.json: 15 probes of the first review and 28 new ones; fixtures/pw-review2-paint.json: the 29
 * export permits with a painting label), copied from gates/r35/review/r35-pw-composite/r2/data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OpportunityChip } from '@/components/feed/opportunity-chip';
import { maskText } from '@/components/format';
import { isAlertLabel, pwRuleOf } from '@/lib/signals/lead-rules';
import { shownHold } from '@/lib/signals/alert-gate';
import { matchOne, matchSignals, type MatchProfile, type MatchSignal } from '@/lib/signals/match';
import { briefFor, cardBrief, MAX_WHY, PW_WHY_MORE } from '@/lib/signals/brief';
import { briefForLang, cardBriefLang, MAX_WHY_BY_LANG } from '@/lib/signals/brief-i18n';
import { PW_GRAFFITI_PER_DAY, pwCapDecisions, pwPlaceOf, samePlace, streetOf, type PwPast } from '@/lib/signals/pw-caps';
import { loadPwHistory, PW_HISTORY_MAX_PAGES } from '@/lib/signals/pw-history';
import { PW_RULES_FLAG, PW_TRADE } from '@/lib/signals/pw-switch';
import { en } from '@/lib/i18n/en';
import { es } from '@/lib/i18n/es';
import { BANNED } from './banned';

afterEach(() => vi.unstubAllEnvs());
const on = () => vi.stubEnv(PW_RULES_FLAG, '1');
const PW = ['cleaning', 'siding-gutters'];
const NOW = Date.parse('2026-11-21T00:00:00Z');
const DAY = 86_400_000;

interface Probe { set: string; title: string; summary: string; source: string; want?: string; review: { label: string; kind: string | null } }
const probes = JSON.parse(readFileSync('tests/signals/fixtures/pw-review2-probes.json', 'utf8')) as Probe[];
const paint = JSON.parse(readFileSync('tests/signals/fixtures/pw-review2-paint.json', 'utf8')) as Array<{ id: number; source: string; title: string; summary: string; review: { label: string; kind: string | null } }>;

const matchProbe = (p: { title: string; summary: string; source: string }) => {
  const sig = { id: 1, categories: ['roofing'], lat: 41.8, lon: -87.6, state: 'IL', severity: 1, occurred_at: '2026-11-20T00:00:00Z', subtype: 'permit', source: p.source, title: p.title, summary: p.summary, kind: 'permit', contactPath: 'site', data: { subtype: 'permit' } } as MatchSignal;
  const profile = { user_id: 'u', categories: PW, lat: 41.8, lon: -87.6, state: 'IL', radius_mi: 25 } as MatchProfile;
  return matchOne(sig, profile, false, NOW);
};
const alertOf = (p: { title: string; summary: string; source: string }) => {
  const m = matchProbe(p);
  return !!m && !m.hold && isAlertLabel(m.label);
};

describe('rule fixtures that misfired (review 2, P3)', () => {
  it('the reviewer probes with a wanted answer all come out right', () => {
    on();
    const wrong: string[] = [];
    // 'Paint | 12 INTERIOR PLAZA' wanted no alert only because the street name said interior; veto words no longer read the address (PR 37 review).
    for (const p of probes.filter((x) => x.want && !/INTERIOR PLAZA/.test(x.summary))) {
      const alert = alertOf(p);
      if (alert !== (p.want === 'want heads-up')) wrong.push(`${p.want}: ${p.title} | ${p.summary}`);
    }
    expect(wrong).toEqual([]);
  });
  it('the first review probes stay fixed, and the footings and slab permit is no card', () => {
    on();
    const first = probes.filter((x) => x.set === 'first-review');
    expect(first.length).toBe(15);
    const sent = first.filter(alertOf).map((p) => p.title);
    expect(sent).toEqual(['Roof and siding permit in Chicago']);
    const slab = first.find((p) => /Footings and slab/.test(p.summary))!;
    expect(matchProbe(slab)).toBeNull();
  });
  it.each([
    ['a paint booth', 'Painting permit in Chicago', 'Paint booth installation | Commercial | $45,000 job value | 12 W MAIN ST'],
    ['a rooftop deck', 'Deck permit in Chicago', 'Rooftop deck | $30,000 job value | 100 N STATE ST'],
    ['a mezzanine and loading dock deck', 'Deck permit in Chicago', 'Loading dock and mezzanine deck | Industrial | $80,000 job value | 100 N STATE ST'],
    ['a construction site fence', 'Fence permit in Chicago', 'Chain link fence around construction site | $3,000 job value | 12 W MAIN ST'],
    ['a temporary event fence', 'Fence permit in Chicago', 'Temp fence for event | $1,200 job value | 12 W MAIN ST'],
    ['a $0 job value', 'Siding permit in Chicago', 'Siding | $0 job value | 12 W MAIN ST'],
    ['a public right of way apron', 'Concrete permit in Chicago', 'Driveway apron | Public right of way | $6,000 job value | 12 W MAIN ST'],
    ['a generator slab', 'Concrete permit in Chicago', 'Slab for generator | Utility | $6,000 job value | 12 W MAIN ST'],
    ['pools and a patio', 'Concrete permit in Chicago', 'Swimming pools | Patio | $60,000 job value | 12 W MAIN ST'],
    ['patio in the street name', 'Roof permit in Chicago', 'Reroof | $9,000 job value | PATIO DR UNIT 4'],
    ['deck in the street name', 'Roof permit in Raleigh', 'Reroof | $9,000 job value | Deck House Ln, Raleigh'],
    ['a storefront word only in the address (street)', 'Tenant fit-out permit in San Francisco', 'Office tenant improvement, 12th floor | $120,000 job value | 525 MARKET ST'],
    ['a storefront word only in the address (Shop Rd)', 'Tenant fit-out permit in Chicago', 'Tenant build-out | Medical office | $90,000 job value | Shop Rd'],
    ['an interior demolition for a future retail tenant', 'Tenant fit-out permit in Chicago', 'Interior demolition for future retail tenant | $20,000 job value | 12 W MAIN ST'],
  ])('%s is no heads-up', (_n, title, summary) => {
    on();
    expect(alertOf({ title, summary, source: 'socrata-chicago-permits' })).toBe(false);
  });
  it('veto words are never read from the address: 410 INDUSTRIAL DR, 31 PUBLIC RD, 9 UTILITY LN, 7 PARKING LN still send', () => {
    on();
    for (const [title, summary] of [
      ['Deck permit in Chicago', 'Residential | Deck | $12,000 job value | 410 INDUSTRIAL DR'],
      ['Concrete permit in Chicago', 'Residential | Driveway replacement | $6,000 job value | 31 PUBLIC RD'],
      ['Concrete permit in Chicago', 'Residential | Patio | $6,000 job value | 9 UTILITY LN'],
      ['Deck permit in Chicago', 'Residential | Deck | $12,000 job value | 7 ROOF GARDEN CT'],
      ['Painting permit in Chicago', 'Exterior painting | $4,000 job value | 3 INTERIOR PLAZA'],
    ]) expect(alertOf({ title, summary, source: 'socrata-chicago-permits' }), summary).toBe(true);
    // the same words in the type still veto
    expect(alertOf({ title: 'Deck permit in Chicago', summary: 'Industrial deck | $12,000 job value | 410 INDUSTRIAL DR', source: 'socrata-chicago-permits' })).toBe(false);
    expect(alertOf({ title: 'Concrete permit in Chicago', summary: 'Driveway apron | Public right of way | $6,000 job value | 31 PUBLIC RD', source: 'socrata-chicago-permits' })).toBe(false);
  });
  it('a printed $0 is a value, not "none": no heads-up even with the exterior word in the type', () => {
    on();
    expect(pwRuleOf({ source: 'socrata-chicago-permits', subtype: 'permit', kind: 'permit', title: 'Siding permit in Chicago', summary: 'Siding | $0 job value | 12 W MAIN ST' }).label).toBe('market_insight');
    expect(pwRuleOf({ source: 'socrata-chicago-permits', subtype: 'permit', kind: 'permit', title: 'Siding permit in Chicago', summary: 'Siding | 12 W MAIN ST' }).label).toBe('coming_soon');
  });
  it('real exterior work that only looks like noise still sends', () => {
    on();
    for (const [title, summary] of [
      ['Deck permit in Raleigh', 'Building | Deck/Porch | $12,995 job value | 7804 Prospector Pl'],
      ['Fence permit in Chicago', 'Wood privacy fence | Residential | $4,500 job value | 12 W MAIN ST'],
      ['Concrete permit in Chicago', 'Residential | Driveway replacement | $6,000 job value | 12 W MAIN ST'],
      ['Tenant fit-out permit in Chicago', 'Tenant build-out | Restaurant | $90,000 job value | 12 W MAIN ST'],
      ['Deck permit in Chicago', 'Porch,Deck,Balcony,or Fire Escape | $7,000 job value | 1845 W ROSCOE ST'],
    ]) expect(alertOf({ title, summary, source: 'socrata-chicago-permits' }), `${title} | ${summary}`).toBe(true);
  });
});

describe('painting: the record\'s own exterior paint type wins (review 2, r2-paint.json)', () => {
  it('the four fixtures that lost real exterior repaints now send, with the painting line', () => {
    on();
    const fixtures = probes.filter((p) => p.want === 'want heads-up' && /paint/i.test(p.title));
    expect(fixtures.map((p) => p.summary)).toEqual([
      'Exterior painting | $6,000 job value | 12 W MAIN ST',
      'Exterior repaint | Residential | $7,500 job value | 12 W MAIN ST',
      'Exterior painting | $4,000 job value | 12 W MAIN ST',
      'Interior and exterior painting | $8,000 job value | 12 W MAIN ST',
      'Repaint exterior | Residential | $9,000 job value | 12 W MAIN ST',
    ]);
    for (const p of fixtures) {
      expect(pwRuleOf({ source: p.source, subtype: 'permit', kind: 'permit', title: p.title, summary: p.summary }), p.summary).toEqual({ label: 'coming_soon', kind: 'painting' });
    }
  });
  it('an indoor label or an interior word without an exterior paint type is still no card', () => {
    on();
    for (const [title, summary] of [
      ['Painting and electrical permit in Chicago', 'Interior painting | $6,000 job value | 12 W MAIN ST'],
      ['Plumbing and painting permit in Chicago', 'Residential | $7,500 job value | 12 W MAIN ST'],
      ['Painting permit in Chicago', 'Interior painting | $3,000 job value | 12 W MAIN ST'],
    ]) expect(pwRuleOf({ source: 'socrata-chicago-permits', subtype: 'permit', kind: 'permit', title, summary }).label, summary).toBe('context');
  });
  it('the 29 real export permits with a painting label: none changes (none names an exterior repaint)', () => {
    on();
    expect(paint.length).toBe(29);
    const changed = paint.filter((r) => {
      const now = pwRuleOf({ source: r.source, subtype: 'permit', kind: 'permit', title: r.title, summary: r.summary });
      return now.label !== r.review.label || now.kind !== r.review.kind;
    });
    expect(changed.map((r) => r.id)).toEqual([]);
  });
});

describe('P2-A: a graffiti card held by the daily cap says so (EN and ES)', () => {
  const GRAFFITI = { subtype: '311', source: 'socrata-sf-311', kind: 'civic', title: '311 request in San Francisco: Graffiti Private / not_offensive', summary: 'Graffiti Private | not_offensive' };
  const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  it('the stored hold stays held (no migration); the feed shows daily_cap for graffiti and same_place for a permit', () => {
    expect(shownHold('held', [], GRAFFITI.summary, undefined, GRAFFITI)).toBe('daily_cap');
    const fence = { subtype: 'permit', source: 'socrata-chicago-permits', kind: 'permit', title: 'Fence permit in Chicago', summary: 'Wood privacy fence | $4,500 job value | 12 W MAIN ST' };
    expect(shownHold('held', [], fence.summary, undefined, fence)).toBe('same_place');
    // unchanged: no record, a record the pw rules never want, the other holds
    expect(shownHold('held', [], 'x')).toBe('held');
    expect(shownHold('held', [], 'x', undefined, { subtype: 'permit', source: 'socrata-chicago-permits', kind: 'permit', title: 'Roof permit in Chicago', summary: 'Reroofing | $9,000 job value | 12 W MAIN ST' })).toBe('held');
    expect(shownHold('background', [], 'x', undefined, fence)).toBe('background');
  });
  it('a capped graffiti match is stored as held by the scan', () => {
    on();
    const g = (id: number, k: number): MatchSignal => ({ id, categories: ['painting', 'cleaning'], lat: 37.70 + k * 0.01, lon: -122.41, state: 'CA', severity: 1, occurred_at: '2026-11-20T10:00:00Z', subtype: '311', source: GRAFFITI.source, title: GRAFFITI.title, summary: GRAFFITI.summary, kind: 'civic' });
    const rows = matchSignals([0, 1, 2, 3].map((k) => g(10 + k, k)), [{ user_id: 'u', categories: PW, lat: 37.72, lon: -122.41, state: 'CA', radius_mi: 25 } as MatchProfile], undefined, new Date('2026-11-20T18:00:00Z'), false);
    expect(rows.filter((r) => r.alert_hold === 'held').length).toBe(1);
    expect(rows.length).toBe(4);
  });
  it('the chip says the daily limit was reached, never "still checking"', () => {
    const enChip = plain(renderToStaticMarkup(createElement(OpportunityChip, { label: 'coming_soon', hold: 'daily_cap', lang: 'en' })));
    const esChip = plain(renderToStaticMarkup(createElement(OpportunityChip, { label: 'coming_soon', hold: 'daily_cap', lang: 'es' })));
    expect(enChip).toContain('Alert limit');
    expect(enChip).toContain(`limit of ${PW_GRAFFITI_PER_DAY} emailed alerts a day and one per block a week`);
    expect(enChip).not.toMatch(/still checking/i);
    expect(esChip).toContain('Límite de alertas');
    expect(esChip).toContain(`límite de ${PW_GRAFFITI_PER_DAY} alertas por correo al día y una por cuadra a la semana`);
    expect(esChip).not.toMatch(/revisando/i);
    const place = plain(renderToStaticMarkup(createElement(OpportunityChip, { label: 'coming_soon', hold: 'same_place', lang: 'en' })));
    expect(place).toContain('An alert for this address or one close by already went out this week');
    expect(plain(renderToStaticMarkup(createElement(OpportunityChip, { label: 'coming_soon', hold: 'same_place', lang: 'es' })))).toContain('Esta semana ya salió una alerta de esta dirección o de una cercana');
    // the old note is untouched for a held card that is neither
    expect(plain(renderToStaticMarkup(createElement(OpportunityChip, { label: 'coming_soon', hold: 'held', lang: 'en' })))).toMatch(/still checking/i);
  });
  it('the new notes have EN and ES twins and obey the wording rules', () => {
    for (const k of ['hold.daily_cap.chip', 'hold.daily_cap.note', 'hold.same_place.note']) {
      for (const d of [en, es] as Record<string, string>[]) {
        expect(d[k], k).toBeTruthy();
        for (const b of BANNED) expect(d[k], k).not.toMatch(b);
        expect(d[k], k).not.toMatch(/—|–/);
      }
    }
  });
});

describe('P2-B: a locked member\'s pw card gets a neutral line by its label (EN and ES)', () => {
  const title = 'Deck permit in Raleigh';
  const summary = 'Building | Deck/Porch | $12,995 job value | 7804 Prospector Pl';
  const base = { source: 'arcgis-raleigh-permits', kind: 'permit', subtype: 'permit', trade: PW_TRADE };
  it('masked text (web feed) and null text (app) never read "does not usually follow"', () => {
    on();
    for (const label of ['coming_soon', 'act_now', 'market_insight'] as const) {
      const wantKey = label === 'market_insight' ? 'brief.pw.locked.feed' : 'brief.pw.locked.alert';
      for (const text of [{ title: maskText(title), summary: maskText(summary) }, { title: null, summary: null }, { title: maskText(title), summary: null }]) {
        const input = { ...base, ...text, label };
        expect(briefFor(input).why, `${label} ${JSON.stringify(text)}`).toBe(PW_WHY_MORE[wantKey]);
        expect(briefForLang(input, 'es').why).toBe((es as Record<string, string>)[wantKey]);
        expect(briefFor(input).why).not.toMatch(/does not usually follow|roof/i);
        expect(briefForLang(input, 'es').why).not.toMatch(/no suele traer|techo/i);
      }
    }
  });
  it('the card builders: the app passes null text, the web passes masked text', () => {
    on();
    const app = cardBrief({ ...base, title: null, summary: null, label: 'coming_soon', url: null, occurredAt: '2026-11-20T00:00:00Z', base: 'https://x.test' });
    expect(app.why).toBe(PW_WHY_MORE['brief.pw.locked.alert']);
    const web = cardBriefLang({ ...base, title: maskText(title), summary: maskText(summary), label: 'market_insight', url: null, occurredAt: '2026-11-20T00:00:00Z', base: 'https://x.test' }, 'es');
    expect(web.why).toBe((es as Record<string, string>)['brief.pw.locked.feed']);
  });
  it('the unlocked card and a visible record the pw rules do not want keep their lines', () => {
    on();
    expect(briefFor({ ...base, title, summary, label: 'coming_soon' }).why).toMatch(/deck or porch permit/);
    expect(briefFor({ ...base, title: 'Roof permit in Chicago', summary: 'Reroofing | $9,000 job value | 12 W MAIN ST', label: 'market_insight' }).why).toBe(PW_WHY_MORE['brief.pw.other']);
  });
  it('the neutral lines fit the length limits, have twins and obey the wording rules', () => {
    for (const k of ['brief.pw.locked.alert', 'brief.pw.locked.feed'] as const) {
      expect(PW_WHY_MORE[k].length, k).toBeLessThanOrEqual(MAX_WHY);
      expect((es as Record<string, string>)[k].length, k).toBeLessThanOrEqual(MAX_WHY_BY_LANG.es);
      expect((en as Record<string, string>)[k]).toBe(PW_WHY_MORE[k]);
      for (const b of BANNED) expect(PW_WHY_MORE[k], k).not.toMatch(b);
    }
  });
});

describe('P2-C: one card per building or complex means the same place', () => {
  const b = (summary: string, lat: number, lon: number, kind = 'siding') => pwPlaceOf(kind, { summary, lat, lon, subtype: 'permit', kind: 'permit' })!;
  it('the same street name 20 miles apart is not one building', () => {
    expect(samePlace(b('Deck | 120 MAIN ST', 41.76, -87.60), b('Fence | 150 MAIN ST', 42.05, -87.70))).toBe(false);
  });
  it('the same address, and a complex 35 metres across, are one place', () => {
    expect(samePlace(b('Reroof | 500 VALENCIA ST', 37.76, -122.42), b('Siding | 500 VALENCIA ST', 37.76, -122.42))).toBe(true);
    expect(samePlace(b('X | 10010 N CANOGA AVE BLDG. B', 34.25205, -118.59708), b('X | 10000 N CANOGA AVE BLDG C', 34.25175, -118.59713))).toBe(true);
    // 65 metres: over the limit
    expect(samePlace(b('X | 10010 N CANOGA AVE BLDG. B', 34.25205, -118.59708), b('X | 9950 N CANOGA AVE BLDG A', 34.25147, -118.59712))).toBe(false);
  });
  it('Queens house numbers: the block number is part of the place', () => {
    expect(streetOf('General Construction | Queens | 67-30 DARTMOUTH STREET')).toEqual({ street: 'DARTMOUTH STREET', num: 30, block: 67 });
    expect(streetOf('X | 500 VALENCIA ST')).toEqual({ street: 'VALENCIA ST', num: 500, block: null });
    expect(samePlace(b('x | 67-30 DARTMOUTH STREET', 40.72, -73.85), b('x | 68-12 DARTMOUTH STREET', 40.72, -73.85))).toBe(false);
    expect(samePlace(b('x | 67-30 DARTMOUTH STREET', 40.72, -73.85), b('x | 67-34 DARTMOUTH STREET', 40.72001, -73.85001))).toBe(true);
    expect(samePlace(b('x | 67-30 DARTMOUTH STREET', 40.72, -73.85), b('x | 67-30 DARTMOUTH STREET', 40.72, -73.85))).toBe(true);
  });
  it('no point: judged by the address alone, and a point-less place never matches by point', () => {
    const a = pwPlaceOf('siding', { summary: 'X | 500 VALENCIA ST', subtype: 'permit', kind: 'permit' })!;
    expect(samePlace(a, a)).toBe(true);
    expect(samePlace(pwPlaceOf('graffiti', {})!, pwPlaceOf('graffiti', {})!)).toBe(false);
  });
  it('a second card is HELD (stored, feed only), never dropped', () => {
    const t0 = Date.parse('2026-11-20T12:00:00Z');
    const dec = (card: ReturnType<typeof b>, past: PwPast[]) => pwCapDecisions([{ place: card, alert: true }], past, t0)[0];
    const first: PwPast = { place: b('Reroof | 500 VALENCIA ST', 37.76, -122.42), at: t0 - 2 * DAY, alert: true };
    expect(dec(b('Siding | 500 VALENCIA ST', 37.76, -122.42), [first])).toBe('hold');
    expect(dec(b('Siding | 500 VALENCIA ST', 37.76, -122.42), [{ ...first, at: t0 - 8 * DAY }])).toBe('keep');
    expect(pwCapDecisions([{ place: b('a | 1234 W OAK ST', 41.9, -87.66), alert: true }, { place: b('b | 1260 W OAK ST', 41.9001, -87.6595), alert: true }], [], t0)).toEqual(['keep', 'hold']);
  });
  it('in a scan the second card is in the rows with hold held', () => {
    on();
    const s = (id: number, summary: string): MatchSignal => ({ id, categories: ['siding-gutters'], lat: 37.76, lon: -122.42, state: 'CA', severity: 1, occurred_at: '2026-11-20T10:00:00Z', subtype: 'permit', source: 'socrata-sf-permits', title: 'Siding permit in San Francisco', summary, kind: 'permit', contactPath: 'site' });
    const rows = matchSignals([s(1, 'Siding | $9,000 job value | 500 VALENCIA ST'), s(2, 'Siding | $9,000 job value | 504 VALENCIA ST')], [{ user_id: 'u', categories: PW, lat: 37.76, lon: -122.42, state: 'CA', radius_mi: 25 } as MatchProfile], undefined, new Date('2026-11-20T18:00:00Z'), false);
    expect(rows.length).toBe(2);
    expect(rows.filter((r) => r.alert_hold === 'held').length).toBe(1);
  });
  it('only an alert takes a place: a feed-only card, or a card held by the cap, blocks nothing', () => {
    const t0 = Date.parse('2026-11-20T12:00:00Z');
    const place = b('Fence | 5650 FARLEY DR', 35.78, -78.64, 'fence');
    const feedOnly: PwPast = { place: b('New home | 5611 FARLEY DR', 35.7801, -78.6401, 'new-home'), at: t0 - DAY, alert: false };
    expect(pwCapDecisions([{ place, alert: true }], [feedOnly], t0)).toEqual(['keep']);
    // a feed-only card in the same scan, then an alert for the same building
    expect(pwCapDecisions([{ place: feedOnly.place, alert: false }, { place, alert: true }], [], t0)).toEqual(['keep', 'keep']);
    // graffiti held by the day cap does not take its block
    const g = (k: number) => pwPlaceOf('graffiti', { lat: 37.70 + k * 0.01, lon: -122.41 })!;
    const today: PwPast[] = [0, 1, 2].map((k) => ({ place: g(k), at: t0 - 3_600_000, alert: true }));
    expect(pwCapDecisions([{ place: g(5), alert: true }], today, t0)).toEqual(['hold']);
    expect(pwCapDecisions([{ place: g(5), alert: true }], today, t0 + DAY)).toEqual(['keep']);
  });
});

// A fake database for pw-history.ts: holler_matches and holler_signals in memory, with order, range, in, gte and a request counter.
function fakeDb(matches: Array<Record<string, unknown>>, signals: Array<Record<string, unknown>>) {
  const stat = { queries: 0 };
  return {
    stat,
    from(table: string) {
      const q = {
        filters: [] as Array<(r: Record<string, unknown>) => boolean>,
        ord: null as null | { col: string; asc: boolean },
        rng: null as null | [number, number],
        select() { return q; },
        in(col: string, vals: unknown[]) { const set = new Set(vals); q.filters.push((r) => set.has(r[col])); return q; },
        gte(col: string, v: string) { q.filters.push((r) => (r[col] as string) >= v); return q; },
        order(col: string, o?: { ascending?: boolean }) { q.ord = { col, asc: o?.ascending !== false }; return q; },
        range(a: number, b: number) { q.rng = [a, b]; return q; },
        then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
          stat.queries++;
          let rows = table === 'holler_matches' ? matches : signals;
          for (const f of q.filters) rows = rows.filter(f);
          if (q.ord) { const { col, asc } = q.ord; rows = [...rows].sort((x, y) => ((x[col] as number) - (y[col] as number)) * (asc ? 1 : -1)); }
          if (q.rng) rows = rows.slice(q.rng[0], q.rng[1] + 1);
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

describe('P3: the history read', () => {
  const NOWD = new Date('2026-11-20T18:00:00Z');
  const prof = (i: number): MatchProfile => ({ user_id: `pw${i}`, categories: PW, lat: 37.7, lon: -122.4, state: 'CA', radius_mi: 25 } as MatchProfile);
  const graffitiSig = (id: number, k: number) => ({ id, source: 'socrata-sf-311', kind: 'civic', categories: ['painting', 'cleaning'], subtype: '311', title: '311 request in San Francisco: Graffiti Private / not_offensive', summary: 'Graffiti Private | not_offensive', lat: 37.70 + k * 0.01, lon: -122.41 });
  const iso = (ms: number) => new Date(ms).toISOString();

  it('a successful read: the 7-day window, two members, the alert flag and the place', async () => {
    on();
    const sigs = [graffitiSig(1, 0), graffitiSig(2, 1), graffitiSig(3, 2)];
    const matches = [
      { id: 1, user_id: 'pw0', signal_id: 1, created_at: iso(NOWD.getTime() - 3_600_000), alert_hold: null },
      { id: 2, user_id: 'pw0', signal_id: 2, created_at: iso(NOWD.getTime() - 2 * DAY), alert_hold: 'held' },
      { id: 3, user_id: 'pw1', signal_id: 3, created_at: iso(NOWD.getTime() - 3_600_000), alert_hold: null },
      { id: 4, user_id: 'pw1', signal_id: 1, created_at: iso(NOWD.getTime() - 9 * DAY), alert_hold: null }, // outside the window
    ];
    const h = await loadPwHistory(fakeDb(matches, sigs) as never, [prof(0), prof(1)], NOWD);
    expect([...h.unknown]).toEqual([]);
    expect(h.history.get('pw0')!.map((p) => p.alert).sort()).toEqual([false, true]);
    expect(h.history.get('pw1')!.length).toBe(1);
    expect(h.history.get('pw0')![0].place.kind).toBe('graffiti');
  });
  it('only cards shown under the pw trade count: a roof-only permit, a card another trade shows, are left out', async () => {
    on();
    const roof = { id: 10, source: 'socrata-chicago-permits', kind: 'permit', categories: ['roofing'], subtype: 'permit', title: 'Roof permit in Chicago', summary: 'Reroofing | $9,000 job value | 500 VALENCIA ST', lat: 37.7, lon: -122.4 };
    const siding = { ...roof, id: 11, title: 'Siding permit in Chicago', categories: ['siding-gutters'], summary: 'Siding | $9,000 job value | 520 VALENCIA ST' };
    const matches = [10, 11].map((sid, i) => ({ id: i + 1, user_id: 'pw0', signal_id: sid, created_at: iso(NOWD.getTime() - 3_600_000), alert_hold: null }));
    const h = await loadPwHistory(fakeDb(matches, [roof, siding]) as never, [prof(0)], NOWD);
    expect(h.history.get('pw0')!.map((p) => p.place.street)).toEqual(['VALENCIA ST']);
    expect(h.history.get('pw0')!.length).toBe(1); // the siding permit only
    // so a siding permit next door is not held by the roof-only card the member had before the switch
    const mine: MatchSignal[] = [{ id: 12, categories: ['siding-gutters'], lat: 37.7, lon: -122.4, state: 'CA', severity: 1, occurred_at: '2026-11-20T10:00:00Z', subtype: 'permit', source: 'socrata-chicago-permits', title: 'Siding permit in Chicago', summary: 'Siding | $9,000 job value | 508 VALENCIA ST', kind: 'permit', contactPath: 'site' }];
    const h2 = await loadPwHistory(fakeDb(matches.slice(0, 1), [roof]) as never, [prof(0)], NOWD);
    expect(matchSignals(mine, [prof(0)], undefined, NOWD, false, h2)[0].alert_hold).toBeUndefined();
  });
  it('newest first: 100 members, 21,000 matches in the week, the cut rows are the old ones, today\'s graffiti are seen', async () => {
    on();
    const profiles = Array.from({ length: 100 }, (_, i) => prof(i));
    const sigs = [graffitiSig(1, 0), graffitiSig(2, 1), graffitiSig(3, 2), { ...graffitiSig(4, 3) }, { ...graffitiSig(5, 4) }];
    const matches: Array<Record<string, unknown>> = [];
    let id = 1;
    // 21,000 old matches (3 to 6 days ago) of one signal: more than the 20 pages the read takes
    for (let k = 0; k < 21_000; k++) matches.push({ id: id++, user_id: `pw${k % 100}`, signal_id: 5, created_at: iso(NOWD.getTime() - (3 + (k % 3)) * DAY), alert_hold: null });
    // member 0 already got 3 graffiti alerts today (the newest rows: the highest ids)
    for (const sid of [1, 2, 3]) matches.push({ id: id++, user_id: 'pw0', signal_id: sid, created_at: iso(NOWD.getTime() - 3_600_000), alert_hold: null });
    const h = await loadPwHistory(fakeDb(matches, sigs) as never, profiles, NOWD);
    expect(h.unknown.size).toBe(0); // the oldest rows read are 3 days old: today's rows are all there
    expect(h.history.get('pw0')!.filter((p) => p.alert && NOWD.getTime() - p.at < DAY).length).toBe(3);
    const fresh: MatchSignal = { id: 99, categories: ['painting', 'cleaning'], lat: 37.9, lon: -122.41, state: 'CA', severity: 1, occurred_at: '2026-11-20T10:00:00Z', subtype: '311', source: 'socrata-sf-311', title: graffitiSig(4, 0).title, summary: 'Graffiti Private | not_offensive', kind: 'civic' };
    expect(matchSignals([fresh], [prof(0)], undefined, NOWD, false, h)[0].alert_hold).toBe('held');
  });
  it('a read cut off while still inside the last 36 hours marks the whole chunk unknown', async () => {
    on();
    const profiles = Array.from({ length: 100 }, (_, i) => prof(i));
    const matches: Array<Record<string, unknown>> = [];
    for (let k = 0; k < (PW_HISTORY_MAX_PAGES + 1) * 1000; k++) matches.push({ id: k + 1, user_id: `pw${k % 100}`, signal_id: 1, created_at: iso(NOWD.getTime() - 3_600_000 - (k % 5) * 60_000), alert_hold: null });
    const h = await loadPwHistory(fakeDb(matches, [graffitiSig(1, 0)]) as never, profiles, NOWD);
    expect(h.unknown.size).toBe(100);
  });
  it('a failed read still marks every pw member unknown', async () => {
    on();
    const db = { from: () => ({ select: () => ({ in: () => ({ gte: () => ({ order: () => ({ range: () => Promise.resolve({ data: null, error: { message: 'down' } }) }) }) }) }) }) } as never;
    expect([...(await loadPwHistory(db, [prof(0)], NOWD)).unknown]).toEqual(['pw0']);
  });
});

describe('P3: the cap counts the member\'s own local day', () => {
  const g = (k: number) => pwPlaceOf('graffiti', { lat: 37.70 + k * 0.01, lon: -122.41 })!;
  it('3 at 23:50 UTC and 3 at 00:10 UTC are one Pacific afternoon: the second three are held', () => {
    const before = Date.parse('2026-11-20T23:50:00Z');
    const now = Date.parse('2026-11-21T00:10:00Z');
    const past: PwPast[] = [0, 1, 2].map((k) => ({ place: g(k), at: before, alert: true }));
    const cards = [5, 6, 7].map((k) => ({ place: g(k), alert: true }));
    expect(pwCapDecisions(cards, past, now, true, 'America/Los_Angeles')).toEqual(['hold', 'hold', 'hold']);
    // the same instants read as UTC days would have sent three more
    expect(pwCapDecisions(cards, past, now)).toEqual(['keep', 'keep', 'keep']);
  });
  it('11:30 pm and 12:30 am Pacific are two local days even inside one UTC day', () => {
    const before = Date.parse('2026-11-21T07:30:00Z'); // 11:30 pm Nov 20 in Los Angeles
    const now = Date.parse('2026-11-21T08:30:00Z'); // 12:30 am Nov 21
    const past: PwPast[] = [0, 1, 2].map((k) => ({ place: g(k), at: before, alert: true }));
    expect(pwCapDecisions([{ place: g(5), alert: true }], past, now, true, 'America/Los_Angeles')).toEqual(['keep']);
    expect(pwCapDecisions([{ place: g(5), alert: true }], past, now)).toEqual(['hold']);
  });
  it('the scan uses the member\'s state zone', () => {
    on();
    const mk = (id: number, k: number): MatchSignal => ({ id, categories: ['painting', 'cleaning'], lat: 37.70 + k * 0.01, lon: -122.41, state: 'CA', severity: 1, occurred_at: '2026-11-20T10:00:00Z', subtype: '311', source: 'socrata-sf-311', title: '311 request in San Francisco: Graffiti Private / not_offensive', summary: 'Graffiti Private | not_offensive', kind: 'civic' });
    const p = { user_id: 'u', categories: PW, lat: 37.72, lon: -122.41, state: 'CA', radius_mi: 25 } as MatchProfile;
    const past: PwPast[] = [0, 1, 2].map((k) => ({ place: g(k), at: Date.parse('2026-11-20T23:50:00Z'), alert: true }));
    const rows = matchSignals([mk(1, 6), mk(2, 7)], [p], undefined, new Date('2026-11-21T00:10:00Z'), false, { history: new Map([['u', past]]) });
    expect(rows.map((r) => r.alert_hold)).toEqual(['held', 'held']);
  });
});
