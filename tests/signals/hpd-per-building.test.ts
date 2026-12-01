/**
 * NYC HPD per-building rule (lib/signals/hpd-orders.ts, lead-rules.ts RULES `nyc-hpd-per-building`, repeat-marks.ts point 4): the adapter
 * code, the ingest notes, the heating-season count and the labels each trade gets.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOCRATA_DATASETS, type SocrataDataset } from '@/lib/signals/adapters/socrata-datasets';
import { parseSocrataReport } from '@/lib/signals/adapters/socrata';
import { stripNotes } from '@/lib/signals/carry';
import {
  HPD_NOTES,
  HPD_SEASON_NOTES,
  HPD_SOURCE,
  heatingSeasonOf,
  hpdCodeOf,
  hpdFactsOf,
  seasonFirsts,
  withHpdNotes,
  type SeasonRow,
} from '@/lib/signals/hpd-orders';
import { labelFor, ruleFor, RULES } from '@/lib/signals/lead-rules';
import { markRepeats } from '@/lib/signals/repeat-marks';
import { sanitizeSample } from '@/lib/signals/samples';
import type { CategoryId } from '@/lib/signals/categories';
import type { SignalRowInput } from '@/lib/signals/store';

const HPD = SOCRATA_DATASETS.find((d) => d.id === HPD_SOURCE)! as SocrataDataset;
const NOW = new Date('2026-11-22T12:00:00Z');
const SECRET = 'test-building-ref-secret';
let n = 0;
const hpdRow = (text: string, over: Record<string, unknown> = {}) => ({
  violationid: String(16000000 + ++n), novissueddate: '2026-11-21T00:00:00.000', novdescription: text, currentstatus: 'NOV SENT OUT', violationstatus: 'Open',
  class: 'C', housenumber: '2318', streetname: 'EAST 130 STREET', zip: '10037', latitude: '40.80951', longitude: '-73.94166', ...over,
});
const parse = (rows: unknown[]) => parseSocrataReport(rows, HPD, { now: NOW }).items.map((s) => ({ ...s, placeSlug: null }) as unknown as SignalRowInput);
const HEAT = '§ 27-2029 ADM CODE PROVIDE HEAT TO THE ENTIRE BUILDING';
const HOT_WATER = '§ 27-2031 ADM CODE PROVIDE HOT WATER AT ALL HOT WATER FIXTURES';
const sig = (r: { title?: string | null; summary?: string | null }) => ({ source: HPD_SOURCE, kind: 'civic', subtype: 'violation', title: r.title ?? null, summary: r.summary ?? null });

function db(answer: (k: number) => { data: unknown[] | null; error: { message: string } | null }) {
  const calls: unknown[][] = [];
  let k = 0;
  return {
    calls,
    from: (table: string) => {
      const mine: unknown[] = [['from', table]];
      calls.push(mine);
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'ilike', 'gte', 'lte', 'in', 'order', 'range']) q[m] = (...a: unknown[]) => (mine.push([m, ...a]), q);
      q.then = (res: (v: unknown) => unknown) => Promise.resolve(answer(k++)).then(res);
      return q;
    },
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('hpdCodeOf: class and order text to one fixed code', () => {
  it.each([
    [HEAT, 'C', 'heat'],
    ['§ 27-2028, 2029, 2030 ADM CODE PROVIDE ADEQUATE HEAT THROUGHOUT THE BUILDING', 'C', 'heat'],
    [HOT_WATER, 'C', 'hot-water'],
    ["§ 27-2033 ADM CODE PROVIDE READY ACCESS TO BUILDING'S HEATING SYSTEM", 'C', 'heat-access'],
    ['§ 27-2005 HMC: REPLACE OR REPAIR THE SELF-CLOSING DOOR AT PUBLIC HALL, 1st STORY', 'C', 'c-bldg'],
    ['§ 27-2005 HMC: REPLACE OR REPAIR THE SELF-CLOSING DOOR AT PUBLIC HALL, 1st STORY', 'B', 'b-bldg'],
    ['§ 27-2017 ADM CODE ABATE THE NUISANCE CONSISTING OF MICE IN THE CELLAR', 'C', 'c-bldg'],
    ['§ 27-2005 ADM CODE REPAIR THE ROOF LEAK AT ROOF', 'C', 'c-bldg'],
    ['§ 27-2005 HMC: REPAIR THE BROKEN OUTLET IN THE BATHROOM LOCATED AT APT 2A, 2nd STORY', 'C', 'apt'],
    ['ABATE THE NUISANCE CONSISTING OF MICE IN THE ENTIRE APARTMENT', 'C', 'apt'],
    // An apartment named next to the public hall: the conservative side, feed only.
    ['REPAIR THE ENTRANCE DOOR TO APT 3B AT PUBLIC HALL', 'C', 'apt'],
    ['§ 27-2005 ADM CODE PROPERLY REPAIR THE BROKEN OR DEFECTIVE WOOD FLOOR IN THE FOYER', 'C', 'unk'],
    ['§ 27-2005 HMC: REPLACE THE SELF-CLOSING DOOR AT PUBLIC HALL', 'A', 'unk'],
  ])('%s (class %s) -> %s', (text, cls, code) => {
    expect(hpdCodeOf(cls, text)).toBe(code);
  });

  it('the adapter stores only the code (and, for heat and hot water, the keyed building ref); never the class or the order text', () => {
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
    const [heat, door] = parse([hpdRow(HEAT), hpdRow('§ 27-2005 HMC: REPLACE OR REPAIR THE SELF-CLOSING DOOR AT PUBLIC HALL, 1st STORY')]);
    expect(heat.data?.hpd).toBe('heat');
    expect(heat.data?.bref).toMatch(/^[0-9a-f]{20}$/);
    expect(door.data?.hpd).toBe('c-bldg');
    expect(door.data?.bref).toBeUndefined();
    for (const r of [heat, door]) expect(JSON.stringify(sanitizeSample(r as never))).not.toMatch(/PROVIDE HEAT|SELF-CLOSING|PUBLIC HALL|"class"/);
    expect(HPD.keepFields).toContain('class');
  });
});

describe('ingest notes: written once, from the code; a source cannot forge them', () => {
  it('stripNotes removes every HPD note an incoming summary carries', () => {
    const forged = `NOV SENT OUT | ${HPD_NOTES['c-bldg']} | ${HPD_SEASON_NOTES.heat} | 100 block of EAST 10 STREET`;
    expect(stripNotes(forged)).toBe('NOV SENT OUT | 100 block of EAST 10 STREET');
  });

  it('hpdFactsOf reads what withHpdNotes writes; the season note counts only with a heat or hot water note', () => {
    expect(hpdFactsOf(withHpdNotes('NOV SENT OUT', 'heat', true))).toEqual({ code: 'heat', seasonFirst: true });
    expect(hpdFactsOf(withHpdNotes('NOV SENT OUT', 'c-bldg', true))).toEqual({ code: 'c-bldg', seasonFirst: false });
    expect(hpdFactsOf(withHpdNotes(null, 'unk'))).toEqual({ code: null, seasonFirst: false });
    expect(withHpdNotes(withHpdNotes('x', 'apt'), 'apt')).toBe(`x | ${HPD_NOTES.apt}`);
  });
});

describe('labels: rule nyc-hpd-per-building', () => {
  const title = (words: string) => `Code violation in New York City: ${words}`;
  const L = (words: string, summary: string | null, t: CategoryId | null) => labelFor(sig({ title: title(words), summary }), t);

  it('sits before every other violation rule, and decides every HPD violation row', () => {
    const at = RULES.findIndex((r) => r.id === 'nyc-hpd-per-building');
    expect(at).toBeLessThan(RULES.findIndex((r) => r.id === 'act-violation-named'));
    expect(at).toBeLessThan(RULES.findIndex((r) => r.id === 'ctx-heating-enclosure'));
    expect(ruleFor(sig({ title: title('pests'), summary: null }), 'pest-control')?.id).toBe('nyc-hpd-per-building');
  });

  it('heat: HVAC one heads-up on the first order this season, otherwise feed; never urgent; other trades nothing', () => {
    expect(L('heating or cooling', withHpdNotes('NOV SENT OUT', 'heat', true), 'hvac')).toBe('coming_soon');
    expect(L('heating or cooling', withHpdNotes('NOV SENT OUT', 'heat'), 'hvac')).toBe('market_insight');
    expect(L('heating or cooling', withHpdNotes('NOV SENT OUT', 'heat', true), null)).toBe('coming_soon');
    expect(L('heating or cooling', withHpdNotes('NOV SENT OUT', 'heat', true), 'plumbing')).toBe('context');
  });

  it('hot water: the same for plumbing; heating access is paperwork (feed only)', () => {
    expect(L('plumbing or leak', withHpdNotes(null, 'hot-water', true), 'plumbing')).toBe('coming_soon');
    expect(L('plumbing or leak', withHpdNotes(null, 'hot-water'), 'plumbing')).toBe('market_insight');
    expect(L('plumbing or leak', withHpdNotes(null, 'hot-water', true), 'hvac')).toBe('context');
    expect(L('heating or cooling', withHpdNotes(null, 'heat-access'), 'hvac')).toBe('market_insight');
    expect(L('heating or cooling', withHpdNotes(null, 'heat-access'), 'plumbing')).toBe('context');
  });

  it('class C building-wide keeps the violation rules; painting and keyword watches at most a heads-up', () => {
    const c = withHpdNotes('NOV SENT OUT', 'c-bldg');
    expect(L('pests', c, 'pest-control')).toBe('act_now');
    expect(L('windows or doors and building condition', c, 'windows-doors')).toBe('act_now');
    expect(L('windows or doors and building condition', c, 'handyman')).toBe('coming_soon');
    expect(L('paint or graffiti', c, 'painting')).toBe('coming_soon');
    expect(L('pests', c, null)).toBe('coming_soon');
    expect(L('pests', c, 'roofing')).toBe('context');
  });

  it('apartment, class B building-wide and no note (an old row, a location not stated): feed only, never an alert', () => {
    for (const summary of [withHpdNotes('NOV SENT OUT', 'apt'), withHpdNotes('NOV SENT OUT', 'b-bldg'), 'NOV SENT OUT', null]) {
      expect(L('pests', summary, 'pest-control')).toBe('market_insight');
      expect(L('paint or graffiti', summary, 'painting')).toBe('market_insight');
      expect(L('heating or cooling', summary, 'hvac')).toBe('market_insight');
      expect(L('pests', summary, 'roofing')).toBe('context');
    }
  });
});

describe('heating season: one card per building per season', () => {
  it('heatingSeasonOf: Oct 1 to May 31, named by its first year; no season in summer', () => {
    expect(heatingSeasonOf('2026-10-01T04:00:00Z')).toBe('2026');
    expect(heatingSeasonOf('2027-05-31T04:00:00Z')).toBe('2026');
    expect(heatingSeasonOf('2027-06-01T04:00:00Z')).toBeNull();
    expect(heatingSeasonOf('2026-09-30T04:00:00Z')).toBeNull();
  });

  it('seasonFirsts: the earliest arriving row of a building, code and season; none when a stored row of the key is marked', () => {
    const r = (id: string, over: Partial<SeasonRow> = {}): SeasonRow => ({ building: 'b1', code: 'heat', season: '2026', id, t: Number(id.replace(/\D/g, '')), stored: false, ...over });
    expect([...seasonFirsts([r('x2'), r('x1'), r('x3', { building: 'b2' }), r('x4', { code: 'hot-water' })])].sort()).toEqual(['x1', 'x3', 'x4']);
    expect(seasonFirsts([r('s1', { stored: true, marked: true }), r('x2')]).size).toBe(0);
    // A stored row WITHOUT the mark (stored before the rule) does not use up the season.
    expect([...seasonFirsts([r('s1', { stored: true, marked: false }), r('x2')])]).toEqual(['x2']);
    // A row fetched again is never marked twice.
    expect(seasonFirsts([r('x1', { stored: true, marked: false }), r('x1')]).size).toBe(0);
    // A new season starts over.
    expect([...seasonFirsts([r('s1', { stored: true, marked: true }), r('x2', { season: '2027' })])]).toEqual(['x2']);
  });

  it('markRepeats: two heat orders at one building in one scan make one heads-up; a stored first order makes none; notes on every row', async () => {
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
    const rows = parse([
      hpdRow(HEAT, { novissueddate: '2026-11-20T00:00:00.000' }),
      hpdRow(HEAT, { novissueddate: '2026-11-21T00:00:00.000' }),
      hpdRow(HEAT, { latitude: '40.70001', longitude: '-73.90001' }),
      hpdRow('§ 27-2005 HMC: REPLACE OR REPAIR THE SELF-CLOSING DOOR AT PUBLIC HALL, 1st STORY'),
      hpdRow('§ 27-2005 HMC: PROPERLY REPAIR OR REPLACE THE BROKEN OR DEFECTIVE ELECTRICAL OUTLET LOCATED AT APT 2A'),
    ]);
    const d = db((k) => ({ data: k === 0 ? [] : [], error: null }));
    const out = await markRepeats(d as never, rows);
    expect(out.hpdSeasonFirsts).toBe(2);
    const season = out.rows.map((r) => hpdFactsOf(r.summary).seasonFirst);
    expect(season).toEqual([true, false, true, false, false]);
    expect(out.rows.map((r) => hpdFactsOf(r.summary).code)).toEqual(['heat', 'heat', 'heat', 'c-bldg', 'apt']);
    const read = d.calls[0];
    expect(read).toContainEqual(['eq', 'source', HPD_SOURCE]);
    expect(read).toContainEqual(['in', 'data->>hpd', ['heat', 'hot-water']]);
    expect(read).toContainEqual(['gte', 'occurred_at', '2026-10-01T00:00:00Z']);

    // The same building's first order was stored (and marked) by an earlier scan: no new card.
    const first = out.rows[0];
    const stored = [{ external_id: 'old', lat: first.lat, lon: first.lon, occurred_at: '2026-10-15T04:00:00Z', summary: withHpdNotes('NOV SENT OUT', 'heat', true), bref: first.data?.bref, hpd: 'heat' }];
    const again = await markRepeats(db((k) => ({ data: k === 0 ? stored : [], error: null })) as never, parse([hpdRow(HEAT)]));
    expect(again.hpdSeasonFirsts).toBe(0);
    expect(hpdFactsOf(again.rows[0].summary)).toEqual({ code: 'heat', seasonFirst: false });
  });

  it('markRepeats fails closed: stored orders not read, or no building ref (no secret), or summer: no heat card', async () => {
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
    const failed = await markRepeats(db(() => ({ data: null, error: { message: 'down' } })) as never, parse([hpdRow(HEAT)]));
    expect(failed.hpdSeasonFirsts).toBe(0);
    expect(failed.logs.join(' ')).toMatch(/hpd heat per building: stored orders not read/);
    expect(hpdFactsOf(failed.rows[0].summary)).toEqual({ code: 'heat', seasonFirst: false });
    const summer = await markRepeats(db(() => ({ data: [], error: null })) as never, parse([hpdRow(HEAT, { novissueddate: '2026-07-01T00:00:00.000' })]));
    expect(summer.hpdSeasonFirsts).toBe(0);
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const noRef = await markRepeats(db(() => ({ data: [], error: null })) as never, parse([hpdRow(HEAT)]));
    expect(noRef.hpdSeasonFirsts).toBe(0);
  });

  it('class C orders of one building on one day for one trade are one card (the visit grouping reads the notes)', async () => {
    const rows = parse([
      hpdRow('ABATE THE NUISANCE CONSISTING OF MICE IN THE CELLAR'),
      hpdRow('ABATE THE NUISANCE CONSISTING OF ROACHES IN THE PUBLIC HALL'),
      hpdRow('ABATE THE NUISANCE CONSISTING OF MICE LOCATED AT APT 4C'),
    ]);
    const out = await markRepeats(db(() => ({ data: [], error: null })) as never, rows);
    expect(out.rows[1].data?.projectOf).toBe(`${HPD_SOURCE}:${rows[0].externalId}`);
    // The apartment order means something else for pest control (feed only), so it is not hidden behind the urgent card.
    expect(out.rows[2].data?.projectOf).toBeUndefined();
    expect(labelFor(sig(out.rows[0]), 'pest-control')).toBe('act_now');
    expect(labelFor(sig(out.rows[2]), 'pest-control')).toBe('market_insight');
  });
});
