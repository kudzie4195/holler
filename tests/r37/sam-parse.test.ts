import { describe, expect, it } from 'vitest';
import { adapters as samAdapters, parseSam, parseSamReport, samQuietReasons, samShapeProblem } from '@/lib/signals/adapters/sam';

/**
 * Round 37. The 2026-11-29 22:45 and 10:45 UTC runs of sam-gov logged "parsed 0 of 190 rows, shape may have changed" (an error) on a
 * Saturday and Sunday window. The live history says why that is most likely a false alarm: in-trade notices per posted day were 137 on a
 * Friday, 90 / 79 / 47 on Mon / Tue / Wed, 5 on Saturday 11-21 and 2 on Sunday 11-22. A weekend page is mostly automated goods
 * purchases and awards, which Holler drops on purpose. These tests pin both sides: that window is quiet, a real change is still an error.
 */
const ERROR_LIKE = /\b(error|failed|failure|timeout|timed out|http\s?[45]\d\d|status\s?[45]\d\d)\b/i; // lib/signals/run.ts ERROR_LOG

const place = { city: { name: 'Dallas' }, state: { code: 'TX' } };
const good = (i: number) => ({ noticeId: `g${i}`, title: 'Roof repair building 4', type: 'Combined Synopsis/Solicitation', naicsCode: '238160', postedDate: '2026-11-28', placeOfPerformance: place });
const supply = (i: number) => ({ noticeId: `s${i}`, title: `59--CONNECTOR ${i}`, type: 'Solicitation', naicsCode: '335931', postedDate: '2026-11-29', placeOfPerformance: place });
const award = (i: number) => ({ noticeId: `a${i}`, title: `Award ${i}`, type: 'Award Notice', naicsCode: '238160', postedDate: '2026-11-29', placeOfPerformance: place });
const offTrade = (i: number) => ({ noticeId: `o${i}`, title: `Software ${i}`, type: 'Solicitation', naicsCode: '511210', postedDate: '2026-11-29', placeOfPerformance: place });

async function runSam(opportunitiesData: unknown[]) {
  const logs: string[] = [];
  const fetchImpl = (async () => new Response(JSON.stringify({ totalRecords: opportunitiesData.length, limit: 1000, offset: 0, opportunitiesData }), { status: 200 })) as unknown as typeof fetch;
  const out = await samAdapters[0].fetch({ since: new Date('2026-11-28T00:00:00Z'), fetch: fetchImpl, env: { SAM_API_KEY: 'k' }, log: (m) => logs.push(m) });
  return { out, logs };
}

describe('SAM: a weekend of goods purchases and awards is a quiet window', () => {
  it('190 notices that Holler drops on purpose log a note with the reasons and no error word', async () => {
    const rows = [
      ...Array.from({ length: 120 }, (_, i) => supply(i)),
      ...Array.from({ length: 40 }, (_, i) => award(i)),
      ...Array.from({ length: 30 }, (_, i) => offTrade(i)),
    ];
    expect(rows).toHaveLength(190);
    const r = await runSam(rows);
    expect(r.out).toEqual([]);
    expect(r.logs).toEqual(['sam-gov: 190 notices read, none for our trades (120 goods purchases, 40 awards or special notices, 30 outside our trades)']);
    expect(r.logs.some((l) => ERROR_LIKE.test(l))).toBe(false);
  });

  it('the same page with one in-trade notice still parses it, and logs nothing', async () => {
    const r = await runSam([...Array.from({ length: 60 }, (_, i) => supply(i)), good(1)]);
    expect(r.out).toHaveLength(1);
    expect(r.out[0].state).toBe('TX');
    expect(r.logs).toEqual([]);
  });

  it('parseSam is unchanged: the same rows come out as before the report existed', () => {
    const rows = [good(1), supply(1), award(1), offTrade(1), { noticeId: 'x' }, null, 'text'];
    expect(parseSam({ opportunitiesData: rows }).map((s) => s.externalId)).toEqual(['g1']);
    const rep = parseSamReport({ opportunitiesData: rows });
    expect(rep.rows).toBe(7);
    expect(rep.items.map((s) => s.externalId)).toEqual(['g1']);
    expect(rep.dropped).toEqual({ noIdTitle: 3, notice: 1, supply: 1, offTrade: 1, noPlace: 0, error: 0 });
    expect(samQuietReasons(rep)).toBe('1 goods purchases, 1 awards or special notices, 1 outside our trades, 3 without an id or title');
  });
});

describe('SAM: a changed shape is still an error, and says what changed', () => {
  it('no notice has an id or a title: error that names the keys the first notice has', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, name: 'Roof repair', noticeType: 'Solicitation' }));
    const r = await runSam(rows);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toMatch(/^error: parsed 0 of 30 rows, shape may have changed: no notice has both noticeId and title; the first notice now has: id, name, noticeType$/);
  });

  it('placeOfPerformance gone from every notice of a large page is named', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ noticeId: `n${i}`, title: 'Roof repair', type: 'Solicitation', naicsCode: '238160', postedDate: '2026-11-28', officeAddress: { state: 'TX' } }));
    const r = await runSam(rows);
    expect(r.logs[0]).toMatch(/^error: parsed 0 of 40 rows, shape may have changed: 40 of 40 in-trade notices have no state in placeOfPerformance; the first notice now has: naicsCode, noticeId, officeAddress/);
  });

  it('in-trade notices that all lack a state in placeOfPerformance are named (the state key moved)', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ noticeId: `n${i}`, title: 'Roof repair', type: 'Solicitation', naicsCode: '238160', postedDate: '2026-11-28', placeOfPerformance: { stateCode: 'TX' } }));
    const r = await runSam(rows);
    expect(r.logs[0]).toMatch(/^error: parsed 0 of 30 rows, shape may have changed: 30 of 30 in-trade notices have no state in placeOfPerformance/);
  });

  it('foreign or military places of performance are quiet, not a shape change', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ ...good(i), placeOfPerformance: { city: { name: 'Ramstein' }, state: { code: 'AE' } } }));
    const rep = parseSamReport({ opportunitiesData: rows });
    expect(rep.items).toEqual([]);
    expect(rep.dropped.noPlace).toBe(30);
    expect(rep.inTrade).toBe(30);
    expect(rep.inTradeNoPlace).toBe(0);
    expect(samShapeProblem(rep)).toBeNull();
  });

  it('a small page (under 25) with ids but nothing in our trades logs nothing, as before', async () => {
    const r = await runSam([offTrade(1), offTrade(2), supply(3)]);
    expect(r.logs).toEqual([]);
  });

  it('a body with no opportunitiesData array keeps its own error', async () => {
    const logs: string[] = [];
    const fetchImpl = (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch;
    await samAdapters[0].fetch({ since: new Date(), fetch: fetchImpl, env: { SAM_API_KEY: 'k' }, log: (m) => logs.push(m) });
    expect(logs[0]).toMatch(/^error: sam-gov response has no opportunitiesData array/);
  });
});

describe('SAM: the share rule (round 37 review): one odd notice or a null cannot hide a moved field', () => {
  const renamedPlace = (i: number) => {
    const { placeOfPerformance, ...rest } = good(i);
    return { ...rest, placeOfPerformanceAddress: placeOfPerformance };
  };
  it('A1: placeOfPerformance renamed on 95 in-trade notices plus ONE military-mail notice is still an error', async () => {
    const rows = [...Array.from({ length: 95 }, (_, i) => renamedPlace(i)), ...Array.from({ length: 94 }, (_, i) => supply(i)), { ...good(999), placeOfPerformance: { state: { code: 'AE' } } }];
    const rep = parseSamReport({ opportunitiesData: rows });
    expect(rep.items).toHaveLength(0);
    expect(samShapeProblem(rep)).toBe('95 of 96 in-trade notices have no state in placeOfPerformance');
    const r = await runSam(rows);
    expect(r.logs[0]).toMatch(/^error: parsed 0 of 190 rows, shape may have changed: 95 of 96 in-trade notices have no state in placeOfPerformance; the first notice now has: /);
  });
  it('A2: naicsCode renamed on half of the notices (titles the classifier cannot place) is an error', async () => {
    const renamed = Array.from({ length: 95 }, (_, i) => {
      const { naicsCode, ...rest } = { ...good(i), title: `Z2AA--Bldg ${i} task order` };
      return { ...rest, naics: naicsCode };
    });
    const rep = parseSamReport({ opportunitiesData: [...renamed, ...Array.from({ length: 95 }, (_, i) => supply(i))] });
    expect(rep.items).toHaveLength(0);
    expect(samShapeProblem(rep)).toBe('naicsCode is missing or null on 95 of 190 notices');
  });
  it('A3: placeOfPerformance null on 4 in-trade notices (key present) is an error; a null counts as missing', () => {
    const rows = [...Array.from({ length: 4 }, (_, i) => ({ ...good(i), placeOfPerformance: null })), ...Array.from({ length: 186 }, (_, i) => supply(i))];
    const rep = parseSamReport({ opportunitiesData: rows });
    expect(rep.seen.placeOfPerformance).toBe(186);
    expect(samShapeProblem(rep)).toBe('4 of 4 in-trade notices have no state in placeOfPerformance');
  });
  it('a null type or postedDate on 30% or more of the notices is named; under 30% is quiet', () => {
    const nullType = (n: number) => [...Array.from({ length: n }, (_, i) => ({ ...offTrade(i), type: null })), ...Array.from({ length: 190 - n }, (_, i) => supply(i))];
    expect(samShapeProblem(parseSamReport({ opportunitiesData: nullType(60) }))).toBe('type is missing or null on 60 of 190 notices');
    expect(samShapeProblem(parseSamReport({ opportunitiesData: nullType(40) }))).toBeNull();
    const noDate = [...Array.from({ length: 190 }, (_, i) => ({ ...supply(i), postedDate: '' }))];
    expect(samShapeProblem(parseSamReport({ opportunitiesData: noDate }))).toBe('no notice has postedDate');
  });
  it('the weekend page of the live run (no in-trade notice at all) stays quiet', () => {
    const rep = parseSamReport({ opportunitiesData: [...Array.from({ length: 120 }, (_, i) => supply(i)), ...Array.from({ length: 40 }, (_, i) => award(i)), ...Array.from({ length: 30 }, (_, i) => offTrade(i))] });
    expect(samShapeProblem(rep)).toBeNull();
  });
  it('two in-trade notices without a place on a weekend page are too few to call a shape change', () => {
    const rows = [...Array.from({ length: 2 }, (_, i) => ({ ...good(i), placeOfPerformance: null })), ...Array.from({ length: 188 }, (_, i) => supply(i))];
    expect(samShapeProblem(parseSamReport({ opportunitiesData: rows }))).toBeNull();
  });
});

describe('SAM: the stored line keeps the key names (run.ts) and the health row stays within its 300-character CHECK', () => {
  it('a shape line is kept whole by the run log and the run error, and cut to 300 for holler_source_health.last_error', async () => {
    const { isSchemaLine, SCHEMA_ERROR_MAX } = await import('@/lib/signals/schema-check');
    const { sanitizeHealthError, HEALTH_ERROR_MAX } = await import('@/lib/signals/health');
    const names = Array.from({ length: 40 }, (_, i) => `field${i}Name`);
    const line = `error: parsed 0 of 190 rows, shape may have changed: no notice has both noticeId and title; the first notice now has: ${names.join(', ')}`;
    expect(line.length).toBeGreaterThan(500);
    expect(isSchemaLine(line)).toBe(true);
    expect(SCHEMA_ERROR_MAX).toBeGreaterThanOrEqual(line.length);
    // holler_source_health.last_error: CHECK (char_length(last_error) <= 300). The full line is in holler_scan_runs.error.
    expect(HEALTH_ERROR_MAX).toBe(300);
    expect(sanitizeHealthError(line)!.length).toBeLessThanOrEqual(300);
    expect(sanitizeHealthError(line)!.startsWith('error: parsed 0 of 190 rows, shape may have changed: no notice has both noticeId and title')).toBe(true);
  });
});
