/**
 * Round 45 launch data: NYC HPD heat and hot water live behind HOLLER_NYC_HEAT_LIVE, DC 311 live behind HOLLER_DC_311_LIVE, the Montgomery
 * County violations filter (regression), Arlington County VA permits on probation behind HOLLER_ARLINGTONVA_PERMITS_ENABLED (with the
 * county's required attribution), and Philadelphia 311 readiness. The switch-off snapshot is tests/signals/launch-r45-snapshot.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOCRATA_DATASETS, type SocrataDataset } from '@/lib/signals/adapters/socrata-datasets';
import { ARCGIS_DATASETS } from '@/lib/signals/adapters/arcgis-datasets';
import { buildSocrataAdapter, buildSocrataQuery, parseSocrataReport, socrataSelectColumns } from '@/lib/signals/adapters/socrata';
import { HPD_HEAT_WHERE, montgomeryUncorrectedWhere } from '@/lib/signals/adapters/viol-datasets';
import { HPD_SEASON_NOTES, NYC_HPD_HEAT_SOURCE, hpdFactsOf, withHpdNotes } from '@/lib/signals/hpd-orders';
import { labelFor, ruleFor } from '@/lib/signals/lead-rules';
import { markRepeats } from '@/lib/signals/repeat-marks';
import { sanitizeSample } from '@/lib/signals/samples';
import { dc311Live, nycHeatLive } from '@/lib/signals/launch-switches';
import { isRunNote } from '@/lib/signals/probation-note';
import {
  ARLINGTONVA_ATTRIBUTION,
  ARLINGTONVA_COLUMNS,
  arlingtonVaPermitsEnabled,
  arlingtonVaRecordUrl,
  arlingtonVaRows,
  buildArlingtonVaAdapter,
  buildArlingtonVaUrl,
  parseArlingtonVaReport,
} from '@/lib/signals/adapters/odata-arlingtonva';
import { sourcePlaces } from '@/lib/admin/metros';
import { sourceAttribution } from '@/lib/signals/source-attribution';
import { sourceLabel } from '@/components/signal-meta';
import { CARTO_DATASETS, PHL_311_TYPE_KEYWORDS } from '@/lib/signals/adapters/carto-datasets';
import { categorize } from '@/lib/signals/adapters/socrata';
import { toParseConfig } from '@/lib/signals/adapters/carto';
import type { SignalRowInput } from '@/lib/signals/store';
import type { AdapterContext } from '@/lib/signals/types';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BriefBlock } from '@/components/feed/brief-block';

vi.mock('server-only', () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const NOW = new Date('2026-12-03T15:00:00Z');
const SECRET = 'test-building-ref-secret';

// ---- 1. NYC HPD heat and hot water (HOLLER_NYC_HEAT_LIVE) -------------------------------------------------------------------------
const HEAT_DS = SOCRATA_DATASETS.find((d) => d.id === NYC_HPD_HEAT_SOURCE)! as SocrataDataset;
let n = 0;
const hpdRow = (text: string, over: Record<string, unknown> = {}) => ({
  violationid: String(19500000 + ++n), novissueddate: '2026-12-01T00:00:00.000', novdescription: text, currentstatus: 'NOV SENT OUT',
  class: 'C', housenumber: '2318', streetname: 'EAST 130 STREET', zip: '10037', latitude: '40.80951', longitude: '-73.94166', ...over,
});
const HEAT = '§ 27-2029 ADM CODE PROVIDE HEAT TO THE ENTIRE BUILDING';
const HOT_WATER = '§ 27-2031 ADM CODE PROVIDE HOT WATER AT ALL HOT WATER FIXTURES IN THE ENTIRE APARTMENT LOCATED AT APT 4C, 4th STORY';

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

describe('NYC HPD heat and hot water (socrata-nyc-hpd-heat, HOLLER_NYC_HEAT_LIVE)', () => {
  it('switch off: registered on probation, behind the switch, with the HPD dataset and column allow-list', () => {
    expect(nycHeatLive()).toBe(false);
    expect(HEAT_DS.probation).toBe(true);
    expect(HEAT_DS.flag).toBe('HOLLER_NYC_HEAT_LIVE');
    expect(HEAT_DS.datasetId).toBe('wvxf-dwi5');
    expect(HEAT_DS.selectOnly).toBe(true);
    const a = buildSocrataAdapter(HEAT_DS);
    expect(a.enabled?.()).toBe(false);
    // Never an apartment, a story or a person column.
    expect(socrataSelectColumns(HEAT_DS)).not.toEqual(expect.arrayContaining(['apartment']));
    for (const c of socrataSelectColumns(HEAT_DS)) expect(c).not.toMatch(/apartment|story|owner|first_?name|last_?name/i);
  });

  it('asks only for open class B and C heat and hot water orders', () => {
    const w = buildSocrataQuery(HEAT_DS, NOW).get('$where')!;
    expect(w).toContain(HPD_HEAT_WHERE);
    expect(HPD_HEAT_WHERE).toContain("violationstatus = 'Open' AND class IN ('B','C')");
    for (const n of ['27-2028', '27-2029', '27-2030', '27-2031']) expect(HPD_HEAT_WHERE).toContain(`'%${n}%'`);
    expect(HPD_HEAT_WHERE).toContain("upper(novdescription) like '%HOT WATER%'");
    expect(HPD_HEAT_WHERE).not.toContain('27-2033');
  });

  it('keeps heat (hvac only) and hot water (plumbing only); drops heating access, apartment and other orders; prints the block, never the apartment', () => {
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
    const r = parseSocrataReport(
      [
        hpdRow(HEAT),
        hpdRow(HOT_WATER),
        hpdRow("§ 27-2033 ADM CODE PROVIDE READY ACCESS TO BUILDING'S HEATING SYSTEM"),
        hpdRow('§ 27-2005 HMC: REPAIR THE BROKEN OUTLET IN THE BATHROOM LOCATED AT APT 2A, 2nd STORY'),
        hpdRow('§ 27-2045 ADM CODE REPAIR THE WATER HEATER IN THE CELLAR'),
      ],
      HEAT_DS,
      { now: NOW },
    );
    expect(r.items.map((i) => i.categories)).toEqual([['hvac'], ['plumbing']]);
    expect(r.keptOut).toBe(3);
    expect(r.items.map((i) => i.data?.hpd)).toEqual(['heat', 'hot-water']);
    for (const it of r.items) {
      expect(it.source).toBe(NYC_HPD_HEAT_SOURCE);
      expect(it.data?.bref).toBeTruthy();
      const text = JSON.stringify(sanitizeSample(it));
      expect(text).not.toMatch(/APT|4C|STORY|27-20/);
      expect(it.summary).toContain('2300 block of EAST 130 STREET');
      expect(it.summary).not.toMatch(/\b2318\b/);
    }
  });

  it('markRepeats reads the heat source\'s OWN stored rows and marks the first order per building per season', async () => {
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
    const rows = parseSocrataReport([hpdRow(HEAT), hpdRow(HEAT, { novissueddate: '2026-12-02T00:00:00.000' }), hpdRow(HOT_WATER)], HEAT_DS, { now: NOW })
      .items.map((s) => ({ ...s, placeSlug: null }) as unknown as SignalRowInput);
    const d = db(() => ({ data: [], error: null }));
    const out = await markRepeats(d as never, rows);
    expect(out.hpdSeasonFirsts).toBe(2);
    expect(out.rows.map((r) => hpdFactsOf(r.summary))).toEqual([
      { code: 'heat', seasonFirst: true },
      { code: 'heat', seasonFirst: false },
      { code: 'hot-water', seasonFirst: true },
    ]);
    expect(d.calls[0]).toContainEqual(['eq', 'source', NYC_HPD_HEAT_SOURCE]);
    // Stored first order already marked: no second heads-up.
    const first = out.rows[0];
    const stored = [{ external_id: 'old', lat: first.lat, lon: first.lon, occurred_at: '2026-10-20T04:00:00Z', summary: withHpdNotes('NOV SENT OUT', 'heat', true), bref: first.data?.bref, hpd: 'heat' }];
    const again = await markRepeats(db((k) => ({ data: k === 0 ? stored : [], error: null })) as never, rows.slice(0, 1));
    expect(again.hpdSeasonFirsts).toBe(0);
  });

  describe('one heads-up per building per heating season across the NYC heat sources (HOLLER_NYC_HEAT_LIVE on)', () => {
    /** A fake db that answers each read by what it asks for (source filter and the HEAT_MARK ilike). */
    function dbBy(answer: (q: unknown[][]) => unknown[]) {
      const calls: unknown[][][] = [];
      return {
        calls,
        from: () => {
          const mine: unknown[][] = [];
          calls.push(mine);
          const q: Record<string, unknown> = {};
          for (const m of ['select', 'eq', 'ilike', 'gte', 'lte', 'in', 'order', 'range']) q[m] = (...a: unknown[]) => (mine.push([m, ...a]), q);
          q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: answer(mine), error: null }).then(res);
          return q;
        },
      };
    }
    const has = (q: unknown[][], m: string, ...a: unknown[]) => q.some((c) => c[0] === m && JSON.stringify(c.slice(1)) === JSON.stringify(a));
    const HEAT_311_TITLE = 'HEAT/HOT WATER / ENTIRE BUILDING';
    // The same building point for every source: a NYC 311 complaint and an HPD order at 2318 East 130 Street.
    const LAT = 40.80951;
    const LON = -73.94166;
    const hpdRows = (src: string, rows: Record<string, unknown>[]) => {
      const ds = SOCRATA_DATASETS.find((d) => d.id === src)! as SocrataDataset;
      return parseSocrataReport(rows, ds, { now: NOW }).items.map((x) => ({ ...x, placeSlug: null }) as unknown as SignalRowInput);
    };
    const complaint311 = (i: number, iso: string): SignalRowInput =>
      ({ source: 'socrata-nyc-311', externalId: `311-${i}`, kind: 'civic', title: `311 request in New York City: ${HEAT_311_TITLE}`, summary: 'HEAT/HOT WATER | ENTIRE BUILDING | MANHATTAN', lat: LAT, lon: LON, city: 'New York City', state: 'NY', zip: '10037', categories: ['hvac', 'plumbing'], severity: 2, occurredAt: iso, data: { subtype: '311', bref: buildingRef() }, placeSlug: null }) as unknown as SignalRowInput;
    let refCache: string | undefined;
    const buildingRef = () => refCache ?? (refCache = hpdRows(NYC_HPD_HEAT_SOURCE, [hpdRow(HEAT)])[0].data?.bref as string);
    const markedHpd = (src: string, code: 'heat' | 'hot-water', iso: string) => ({ external_id: `old-${src}-${code}`, lat: LAT, lon: LON, occurred_at: iso, summary: withHpdNotes('NOV SENT OUT', code, true), bref: buildingRef(), hpd: code, source: src });

    it('311 then HPD heat: a building that had a 311 heat card this season gets no HPD heat (HVAC) heads-up', async () => {
      vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
      vi.stubEnv('HOLLER_NYC_HEAT_LIVE', '1');
      const d = dbBy((q) => (has(q, 'eq', 'source', 'socrata-nyc-311') ? [{ external_id: '311-old', lat: LAT, lon: LON, occurred_at: '2026-11-10T14:00:00Z', bref: buildingRef() }] : []));
      const out = await markRepeats(d as never, hpdRows(NYC_HPD_HEAT_SOURCE, [hpdRow(HEAT)]));
      expect(out.hpdSeasonFirsts).toBe(0);
      expect(hpdFactsOf(out.rows[0].summary)).toEqual({ code: 'heat', seasonFirst: false });
      // The HPD read covers both HPD sources; the 311 read asks only for marked complaints since Oct 1.
      expect(d.calls.some((q) => has(q, 'in', 'source', ['socrata-nyc-hpd-violations', NYC_HPD_HEAT_SOURCE]))).toBe(true);
      const read311 = d.calls.find((q) => has(q, 'eq', 'source', 'socrata-nyc-311'))!;
      expect(read311).toContainEqual(['ilike', 'summary', '%3+ heat complaints at this building in 48 hours%']);
      expect(read311).toContainEqual(['gte', 'occurred_at', '2026-10-01T00:00:00Z']);
      // Last season's 311 card does not count.
      const lastSeason = dbBy((q) => (has(q, 'eq', 'source', 'socrata-nyc-311') ? [{ external_id: '311-old', lat: LAT, lon: LON, occurred_at: '2026-03-10T14:00:00Z', bref: buildingRef() }] : []));
      expect((await markRepeats(lastSeason as never, hpdRows(NYC_HPD_HEAT_SOURCE, [hpdRow(HEAT)]))).hpdSeasonFirsts).toBe(1);
    });

    it('311 then HPD hot water: the plumbing heads-up is kept (a 311 heat card counts for heat only)', async () => {
      vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
      vi.stubEnv('HOLLER_NYC_HEAT_LIVE', '1');
      const d = dbBy((q) => (has(q, 'eq', 'source', 'socrata-nyc-311') ? [{ external_id: '311-old', lat: LAT, lon: LON, occurred_at: '2026-11-10T14:00:00Z', bref: buildingRef() }] : []));
      const out = await markRepeats(d as never, hpdRows(NYC_HPD_HEAT_SOURCE, [hpdRow(HEAT), hpdRow(HOT_WATER)]));
      expect(out.rows.map((r) => hpdFactsOf(r.summary))).toEqual([
        { code: 'heat', seasonFirst: false },
        { code: 'hot-water', seasonFirst: true },
      ]);
      expect(labelFor({ source: NYC_HPD_HEAT_SOURCE, kind: 'civic', subtype: 'violation', title: out.rows[1].title, summary: out.rows[1].summary }, 'plumbing')).toBe('coming_soon');
    });

    it('HPD heads-up then 311: the urgent 311 heat card is kept, and no HPD read is made for it', async () => {
      vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
      vi.stubEnv('HOLLER_NYC_HEAT_LIVE', '1');
      const rows = [complaint311(1, '2026-12-02T10:00:00Z'), complaint311(2, '2026-12-02T12:00:00Z'), complaint311(3, '2026-12-02T14:00:00Z')];
      const d = dbBy((q) => (has(q, 'in', 'source', ['socrata-nyc-hpd-violations', NYC_HPD_HEAT_SOURCE]) ? [markedHpd(NYC_HPD_HEAT_SOURCE, 'heat', '2026-11-20T05:00:00Z')] : []));
      const out = await markRepeats(d as never, rows);
      expect(out.heatMarked).toBe(1);
      expect(d.calls.some((q) => q.some((c) => c[0] === 'in' && c[1] === 'source'))).toBe(false);
      // Switch off: the same answer (live behaviour unchanged).
      vi.stubEnv('HOLLER_NYC_HEAT_LIVE', '');
      expect((await markRepeats(dbBy(() => []) as never, rows)).heatMarked).toBe(1);
    });

    it('the 311 cards cannot be read: HPD heads-ups are still marked from the HPD count alone, with a warning', async () => {
      vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
      vi.stubEnv('HOLLER_NYC_HEAT_LIVE', '1');
      const failing311 = {
        from: () => {
          const q: Record<string, unknown> = {};
          let is311 = false;
          for (const m of ['select', 'eq', 'ilike', 'gte', 'lte', 'in', 'order', 'range']) q[m] = (...a: unknown[]) => { if (m === 'eq' && a[1] === 'socrata-nyc-311') is311 = true; return q; };
          q.then = (res: (v: unknown) => unknown) => Promise.resolve(is311 ? { data: null, error: { message: 'down' } } : { data: [], error: null }).then(res);
          return q;
        },
      };
      const out = await markRepeats(failing311 as never, hpdRows(NYC_HPD_HEAT_SOURCE, [hpdRow(HEAT)]));
      expect(out.hpdSeasonFirsts).toBe(1);
      expect(out.logs.join('\n')).toContain('warning: hpd heat per building: NYC 311 heat cards not read');
    });

    it('both HPD sources: an order already marked by one HPD source is not a second heads-up from the other', async () => {
      vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
      vi.stubEnv('HOLLER_NYC_HEAT_LIVE', 'on');
      const d = dbBy((q) => (has(q, 'in', 'source', ['socrata-nyc-hpd-violations', NYC_HPD_HEAT_SOURCE]) ? [markedHpd('socrata-nyc-hpd-violations', 'heat', '2026-11-15T05:00:00Z')] : []));
      const out = await markRepeats(d as never, hpdRows(NYC_HPD_HEAT_SOURCE, [hpdRow(HEAT), hpdRow(HOT_WATER)]));
      // Heat: the probation source's order had the heads-up; hot water at the same building is another trade's first.
      expect(out.rows.map((r) => hpdFactsOf(r.summary))).toEqual([
        { code: 'heat', seasonFirst: false },
        { code: 'hot-water', seasonFirst: true },
      ]);
      // And the other way round: a heat-source card holds back the probation source's order of the same code.
      const back = dbBy((q) => (has(q, 'in', 'source', ['socrata-nyc-hpd-violations', NYC_HPD_HEAT_SOURCE]) ? [markedHpd(NYC_HPD_HEAT_SOURCE, 'hot-water', '2026-11-15T05:00:00Z')] : []));
      const out2 = await markRepeats(back as never, hpdRows('socrata-nyc-hpd-violations', [hpdRow(HOT_WATER)]));
      expect(out2.hpdSeasonFirsts).toBe(0);
    });

    it('switch off: each HPD source reads only its own rows and no 311 read is made (unchanged)', async () => {
      vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
      const d = dbBy(() => []);
      await markRepeats(d as never, hpdRows('socrata-nyc-hpd-violations', [hpdRow(HEAT)]));
      expect(d.calls[0]).toContainEqual(['eq', 'source', 'socrata-nyc-hpd-violations']);
      expect(d.calls.some((q) => has(q, 'eq', 'source', 'socrata-nyc-311') || has(q, 'in', 'source', ['socrata-nyc-hpd-violations', NYC_HPD_HEAT_SOURCE]))).toBe(false);
    });
  });

  it('labels: the first order at a building this season is a heads-up for its own trade only; any other is feed only', () => {
    const base = { source: NYC_HPD_HEAT_SOURCE, kind: 'civic', subtype: 'violation', title: 'Code violation in New York City: heating or cooling' };
    const first = { ...base, summary: withHpdNotes('NOV SENT OUT | 2300 block of EAST 130 STREET', 'heat', true) };
    const later = { ...base, summary: withHpdNotes('NOV SENT OUT | 2300 block of EAST 130 STREET', 'heat', false) };
    expect(ruleFor(first, 'hvac')?.id).toBe('nyc-hpd-per-building');
    expect(labelFor(first, 'hvac')).toBe('coming_soon');
    expect(labelFor(first, 'plumbing')).toBe('context');
    expect(labelFor(later, 'hvac')).toBe('market_insight');
    const hw = { ...base, title: 'Code violation in New York City: plumbing or leak', summary: withHpdNotes('NOV SENT OUT', 'hot-water', true) };
    expect(labelFor(hw, 'plumbing')).toBe('coming_soon');
    expect(labelFor(hw, 'hvac')).toBe('context');
    expect(hpdFactsOf(hw.summary).seasonFirst).toBe(true);
    expect(Object.values(HPD_SEASON_NOTES)).toContain('First HPD hot water order at this building this heating season');
  });

  it('switch on (read when the configs load): live, fetched, labelled, in New York', async () => {
    vi.stubEnv('HOLLER_NYC_HEAT_LIVE', 'on');
    vi.resetModules();
    const { SOCRATA_DATASETS: ds } = await import('@/lib/signals/adapters/socrata-datasets');
    const { SOURCE_DEFAULTS } = await import('@/lib/signals/lead-rules');
    const { PROBATION_SOURCE_IDS, LABEL_PENDING_INTEGRATION } = await import('@/lib/signals/probation');
    const { ALL_ADAPTERS } = await import('@/lib/signals/registry');
    const { enabledDatasets } = await import('@/lib/signals/capabilities');
    const heat = ds.find((d) => d.id === NYC_HPD_HEAT_SOURCE)!;
    expect(heat.probation).toBe(false);
    expect(SOURCE_DEFAULTS[NYC_HPD_HEAT_SOURCE]).toBe('market_insight');
    expect(PROBATION_SOURCE_IDS.has(NYC_HPD_HEAT_SOURCE)).toBe(false);
    expect(LABEL_PENDING_INTEGRATION).not.toContain(NYC_HPD_HEAT_SOURCE);
    const a = ALL_ADAPTERS.find((x) => x.id === NYC_HPD_HEAT_SOURCE)!;
    expect(a.probation).toBeFalsy();
    expect(a.enabled?.()).toBe(true);
    expect(enabledDatasets().map((d) => d.id)).toContain(NYC_HPD_HEAT_SOURCE);
    // The probation HPD source is untouched.
    expect(ds.find((d) => d.id === 'socrata-nyc-hpd-violations')!.probation).toBe(true);
    expect(sourcePlaces().get(NYC_HPD_HEAT_SOURCE)).toBe('new-york');
    // Public claim when on (LAUNCH.md): New York City's feeds gain "violation" (HPD heat and hot water orders are code violations).
    const { CITY_FEEDS } = await import('@/lib/signals/capabilities');
    expect(CITY_FEEDS['new-york-city-ny']).toContain('violation');
  });

  it('reads 2 pages of 500 and keeps a full last page as a run note on its scan_runs row', async () => {
    vi.stubEnv('HOLLER_BUILDING_REF_SECRET', SECRET);
    expect(HEAT_DS.maxPages).toBe(2);
    const logs: string[] = [];
    const page = Array.from({ length: 500 }, () => hpdRow(HEAT));
    const fetch = vi.fn(async () => new Response(JSON.stringify(page), { status: 200 }));
    await buildSocrataAdapter(HEAT_DS).fetch(ctx(fetch as never, logs));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(logs).toContain('probation note: row cap reached: 1000 rows read (limit 1000); older rows in the window were not read');
    // The adapter keeps its note like a probation source (run.ts writes SourceResult.note to holler_scan_runs.error, read as a note).
    expect(buildSocrataAdapter(HEAT_DS).keepsRunNote).toBe(true);
    expect(buildSocrataAdapter(SOCRATA_DATASETS.find((d) => d.id === 'socrata-nyc-311')!).keepsRunNote).toBeUndefined();
    // The scan keeps it on the LIVE source's result (written to holler_scan_runs.error): runScan, dry, with the switch on.
    vi.stubEnv('HOLLER_NYC_HEAT_LIVE', '1');
    const { runScan } = await import('@/lib/signals/run');
    const live = buildSocrataAdapter({ ...HEAT_DS, probation: false });
    const report = await runScan({ dry: true, now: NOW, adapters: [live], fetchImpl: fetch as never });
    expect(report.sources[0].status).toBe('ok');
    // Round 46: a LIVE source's note is labelled "run note:", never "probation note:"; it is still read as a note, not a failure.
    expect(report.sources[0].note).toBe('run note: row cap reached: 1000 rows read (limit 1000); older rows in the window were not read');
    expect(isRunNote(report.sources[0].note)).toBe(true);
    // A live source without keepsRunNote keeps no note (unchanged).
    const plain = await runScan({ dry: true, now: NOW, adapters: [{ ...live, keepsRunNote: undefined }], fetchImpl: fetch as never });
    expect(plain.sources[0].note).toBeUndefined();
  });
});

// ---- 2. DC 311 (HOLLER_DC_311_LIVE) -----------------------------------------------------------------------------------------------
/** The five request types in the 1,283 DC 311 samples (2026-11-23 to 2026-12-03), as the adapter titles them. */
const DC_TITLES: Record<string, string[]> = {
  '311 request in Washington: Illegal Dumping': ['junk-removal'],
  '311 request in Washington: DC Health Rodent & Vector Control': ['pest-control'],
  '311 request in Washington: Graffiti Removal': ['painting', 'cleaning'],
  '311 request in Washington: Vacant Lot - Public Property Only': ['lawn-care', 'landscaping'],
  '311 request in Washington: Grass Mowing Services Missed (DGS)': ['lawn-care'],
};

describe('DC 311 (arcgis-dc-311, HOLLER_DC_311_LIVE)', () => {
  it('switch off: on probation, exactly as before', () => {
    expect(dc311Live()).toBe(false);
    expect(ARCGIS_DATASETS.find((d) => d.id === 'arcgis-dc-311')!.probation).toBe(true);
  });

  it('switch on: live, city work stays background for every sampled type and trade; only a private-property request reaches a member', async () => {
    vi.stubEnv('HOLLER_DC_311_LIVE', 'yes');
    vi.resetModules();
    const { ARCGIS_DATASETS: ds } = await import('@/lib/signals/adapters/arcgis-datasets');
    const rules = await import('@/lib/signals/lead-rules');
    const { PROBATION_SOURCE_IDS } = await import('@/lib/signals/probation');
    expect(ds.find((d) => d.id === 'arcgis-dc-311')!.probation).toBe(false);
    expect(rules.SOURCE_DEFAULTS['arcgis-dc-311']).toBe('context');
    expect(PROBATION_SOURCE_IDS.has('arcgis-dc-311')).toBe(false);
    // Stored, never claimed while it adds no card: no "311" for DC in the city feeds (and so the titles), /check or the coverage map.
    const caps = await import('@/lib/signals/capabilities');
    expect(caps.enabledDatasets().map((d) => d.id)).not.toContain('arcgis-dc-311');
    expect(caps.CITY_FEEDS['washington-dc'] ?? []).not.toContain('311');
    const { localSourcesNear } = await import('@/lib/check/coverage');
    expect(localSourcesNear(38.8951, -77.0364).map((x) => x.id)).not.toContain('arcgis-dc-311');
    // Nor in the 311 guide's feed list (lib/seo/guide-data.ts datasetIds).
    const { GUIDE_DATA_SPECS } = await import('@/lib/seo/guide-data');
    const guide311 = GUIDE_DATA_SPECS['what-311-requests-tell-local-service-businesses'];
    expect(guide311.sources.length).toBeGreaterThan(0);
    expect(guide311.sources).not.toContain('arcgis-dc-311');
    const sig = (title: string) => ({ source: 'arcgis-dc-311', kind: 'civic', subtype: '311', title, summary: 'OPEN', lat: 38.9, lon: -77.03, state: 'DC' });
    for (const [title, trades] of Object.entries(DC_TITLES)) {
      for (const t of [...trades, null]) expect(rules.labelFor(sig(title), t as never), `${title} / ${t}`).toBe('context');
    }
    expect(rules.ruleFor(sig('311 request in Washington: Vacant Lot - Public Property Only'), 'landscaping')?.id).toBe('dc-311-city-work');
    expect(rules.ruleFor(sig('311 request in Washington: Grass Mowing Services Missed (DGS)'), 'lawn-care')?.id).toBe('dc-311-city-work');
    // The mapping the brief asked for, if DC 311 ever sends a request the record marks private.
    expect(rules.labelFor(sig('311 request in Washington: Vacant Lot - Private Property'), 'landscaping')).toBe('coming_soon');
    expect(rules.labelFor(sig('311 request in Washington: Graffiti Removal - Private Property'), 'painting')).toBe('act_now');
  });
});

// ---- 3. Montgomery County MD violations (regression) ------------------------------------------------------------------------------
const MONT = SOCRATA_DATASETS.find((d) => d.id === 'socrata-montgomery-violations')! as SocrataDataset;
const montRow = (over: Record<string, unknown> = {}) => ({
  violation_id: String(800000 + ++n), inspection_date: '2026-11-24T00:00:00.000', item: 'Water Heater', condition: 'Inoperable',
  street_address: '1316 FENWICK LN', zip_code: '20910', latitude: '38.9967', longitude: '-77.0261', ...over,
});
const ctx = (fetch: typeof globalThis.fetch, logs: string[]): AdapterContext => ({ fetch, now: NOW, since: new Date(NOW.getTime() - 86_400_000), env: {}, log: (l: string) => logs.push(l) }) as unknown as AdapterContext;

describe('Montgomery County violations: diagnostic (round 45). Expected to stay at 0 rows until the county publishes uncorrected violations', () => {
  it('the query keeps the uncorrected filter in SoQL (no corrected row uses the page budget): corrected IS NULL, or a correct-by date after today', () => {
    const w = buildSocrataQuery(MONT, NOW).get('$where')!;
    expect(w).toMatch(/^inspection_date > '/);
    expect(w).toContain("(corrected IS NULL OR corrected > '2026-12-03T23:59:59')");
    expect(montgomeryUncorrectedWhere(new Date('2026-12-04T03:30:00Z'))).toContain("'2026-12-03T23:59:59'"); // still Dec 3 in Maryland
    expect(MONT.keepRow).toBeUndefined();
  });

  it('the only rows the old `corrected IS NULL` dropped that this query asks for: a corrected date after today (none has been seen)', () => {
    // The old filter dropped every row with a corrected date. A past date (an actual correction) is still dropped by the server. A date after
    // today, a correct-by deadline if the county ever writes one, is now asked for and parsed. No such row has been seen: every run since the
    // 12-01 remap returned 0 rows with the newest inspection (2026-11-24) inside the window.
    const w = buildSocrataQuery(MONT, NOW).get('$where')!;
    expect(w).toContain("corrected > '2026-12-03T23:59:59'");
    const r = parseSocrataReport([montRow({ corrected: '2026-12-20T00:00:00.000' })], MONT, { now: NOW });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].categories).toContain('plumbing');
  });

  it('a quiet run counts the window once without the filter and says every row there is already corrected', async () => {
    const logs: string[] = [];
    const urls: string[] = [];
    const fetch = vi.fn(async (u: string) => {
      urls.push(String(u));
      const q = new URL(String(u)).searchParams;
      if (q.get('$select') === 'count(*)') return new Response(JSON.stringify([{ count: '57' }]), { status: 200 });
      if (q.get('$limit') === '1') return new Response(JSON.stringify([{ inspection_date: '2026-11-24T00:00:00.000' }]), { status: 200 });
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const items = await buildSocrataAdapter(MONT).fetch(ctx(fetch as never, logs));
    expect(items).toEqual([]);
    expect(logs.join('\n')).toContain(
      'probation note: socrata-montgomery-violations: no rows in the last 30 days pass the filter: the window holds 57 rows and every one has a corrected date (already corrected); the newest record in the dataset is 2026-11-24',
    );
    const countUrl = new URL(urls.find((u) => new URL(u).searchParams.get('$select') === 'count(*)')!);
    const count = countUrl.searchParams.get('$where')!;
    expect(count).toMatch(/^inspection_date > '/);
    expect(count).not.toContain('corrected');
    // An empty window still says "no rows in the last 30 days" (the count is 0).
    const logs2: string[] = [];
    const empty = vi.fn(async (u: string) => {
      const q = new URL(String(u)).searchParams;
      if (q.get('$select') === 'count(*)') return new Response(JSON.stringify([{ count: '0' }]), { status: 200 });
      if (q.get('$limit') === '1') return new Response(JSON.stringify([{ inspection_date: '2026-09-30T00:00:00.000' }]), { status: 200 });
      return new Response('[]', { status: 200 });
    });
    await buildSocrataAdapter(MONT).fetch(ctx(empty as never, logs2));
    expect(logs2.join('\n')).toContain('no rows in the last 30 days; the newest record in the dataset is 2026-09-30');
  });
});

// ---- 4. Arlington County, Virginia permits ----------------------------------------------------------------------------------------
const ARL = (over: Record<string, unknown> = {}) => ({
  permitNbr: `B2600${++n}`, issuedDate: '2026-12-01T14:30:00Z', permitGroupName: 'Building', permitTypeCode: 'Residential', permitSubTypeCode: 'Alteration',
  permitTypeAliasname: 'Residential Alteration', permitDescriptionText: 'Kitchen remodel, replace cabinets and new electrical circuits', permitStatusCode: 'Issued',
  streetAddressText: '2100 N VERNON ST', permitValueAmt: 48500, contractorName: 'Potomac Builders LLC', latitudeCrd: 38.89512, longitudeCrd: -77.11234,
  propertyOwnerName: 'Zyxwvut Personname', permitHolderName: 'Zyxwvut Personname', contractorAddressText: '12 Home Ct', ...over,
});

describe('Arlington County VA permits (odata-arlingtonva-permits)', () => {
  it('switch off: registered, on probation, never fetched; placed in the DC metro', () => {
    expect(arlingtonVaPermitsEnabled()).toBe(false);
    const a = buildArlingtonVaAdapter();
    expect(a.probation).toBe(true);
    expect(a.enabled?.()).toBe(false);
    expect(a.flag).toBe('HOLLER_ARLINGTONVA_PERMITS_ENABLED');
    expect(sourcePlaces().get('odata-arlingtonva-permits')).toBe('washington-dc');
    vi.stubEnv('HOLLER_ARLINGTONVA_PERMITS_ENABLED', '1');
    expect(a.enabled?.()).toBe(true);
  });

  it('the query: issued in the last 7 days, newest first, 500 rows, never an owner or holder column', () => {
    const u = new URL(buildArlingtonVaUrl(NOW));
    expect(u.origin + u.pathname).toBe('https://datahub-v2.arlingtonva.us/api/Permit/Permit');
    expect(u.searchParams.get('$filter')).toBe('issuedDate ge 2026-11-26T00:00:00Z');
    expect(u.searchParams.get('$orderby')).toBe('issuedDate desc');
    expect(u.searchParams.get('$top')).toBe('500');
    expect(u.searchParams.get('$select')).toBe(ARLINGTONVA_COLUMNS.join(','));
    for (const c of ARLINGTONVA_COLUMNS) expect(c).not.toMatch(/owner|holder|contractorAddress/i);
    expect(new URL(buildArlingtonVaUrl(NOW, false)).searchParams.get('$select')).toBeNull();
    expect(arlingtonVaRows({ value: [1] })).toEqual([1]);
    expect(arlingtonVaRows([1])).toEqual([1]);
    expect(arlingtonVaRows({ x: 1 })).toBeNull();
  });

  it('a building permit: exact address, the contractor as a business contact, its own record link; no owner or holder anywhere', () => {
    const r = parseArlingtonVaReport([ARL()], NOW);
    expect(r.items).toHaveLength(1);
    const it = r.items[0];
    expect(it.source).toBe('odata-arlingtonva-permits');
    expect(it.kind).toBe('permit');
    expect(it.summary).toContain('2100 N VERNON ST');
    expect(it.summary).toContain('$48,500 job value');
    expect(it.categories.length).toBeGreaterThan(0);
    expect(it.url).toBe(arlingtonVaRecordUrl(it.externalId));
    expect(it.lat).toBe(38.89512);
    expect((it.contacts ?? []).some((c) => /Potomac Builders/.test(JSON.stringify(c)))).toBe(true);
    const all = JSON.stringify(sanitizeSample(it));
    expect(all).not.toMatch(/Zyxwvut|Personname|Home Ct/);
  });

  it('a right-of-way (PROW) permit: kept only when it names a trade, then at block level with a rounded point and no site contact', () => {
    const prow = (desc: string) => ARL({ permitGroupName: 'Public Right of Way', permitTypeCode: 'PROW', permitSubTypeCode: 'Excavation', permitTypeAliasname: 'PROW', permitDescriptionText: desc });
    const kept = parseArlingtonVaReport([prow('Replace driveway apron and sidewalk with new concrete')], NOW).items;
    expect(kept).toHaveLength(1);
    expect(kept[0].summary).toContain('2100 block of N VERNON ST');
    expect(kept[0].summary).not.toMatch(/\b2100 N VERNON\b/);
    expect(kept[0].lat).toBe(38.895);
    expect((kept[0].contacts ?? []).some((c) => c.role === 'site')).toBe(false);
    const dropped = parseArlingtonVaReport([prow('Excavation')], NOW).items;
    expect(dropped).toEqual([]);
  });

  it('fetch: a refused $select is asked again without it; a second refusal is a schema mismatch; never throws', async () => {
    const logs: string[] = [];
    let call = 0;
    const fetch = vi.fn(async () => (++call === 1 ? new Response('The query specified in the URI is not valid. $select', { status: 400 }) : new Response(JSON.stringify({ value: [ARL()] }), { status: 200 })));
    const items = await buildArlingtonVaAdapter().fetch(ctx(fetch as never, logs));
    expect(items).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(logs[0]).toMatch(/^probation note: odata-arlingtonva-permits: the API refused \$select/);
    const logs2: string[] = [];
    const bad = vi.fn(async () => new Response('Invalid filter', { status: 400 }));
    expect(await buildArlingtonVaAdapter().fetch(ctx(bad as never, logs2))).toEqual([]);
    expect(logs2.join('\n')).toMatch(/error: schema mismatch: the API refused the query/);
    const logs3: string[] = [];
    const wrong = vi.fn(async () => new Response(JSON.stringify({ value: [{ PermitNumber: 'x', IssueDate: '2026-12-01' }] }), { status: 200 }));
    expect(await buildArlingtonVaAdapter().fetch(ctx(wrong as never, logs3))).toEqual([]);
    expect(logs3.join('\n')).toMatch(/schema mismatch: expected permitNbr, issuedDate/);
    const logs4: string[] = [];
    const down = vi.fn(async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    expect(await buildArlingtonVaAdapter().fetch(ctx(down as never, logs4))).toEqual([]);
    expect(logs4[0]).toMatch(/^error: odata-arlingtonva-permits:/);
  });

  it('attribution: the Public Use Notice sentence word for word in English, kept in Spanish; no other source has one', () => {
    expect(ARLINGTONVA_ATTRIBUTION).toBe('Arlington County Data API was used for this purpose, but it is not endorsed or certified by Arlington County.');
    expect(sourceAttribution('odata-arlingtonva-permits')).toBe(ARLINGTONVA_ATTRIBUTION);
    expect(sourceAttribution('odata-arlingtonva-permits', 'es')).toContain(ARLINGTONVA_ATTRIBUTION);
    expect(sourceAttribution('odata-arlingtonva-permits', 'es')).toMatch(/^Usamos la API de datos del Condado de Arlington/);
    for (const id of ['arcgis-arlington-permits', 'socrata-nyc-311', 'arcgis-dc-311', null, undefined, '']) expect(sourceAttribution(id)).toBeNull();
    for (const l of [sourceAttribution('odata-arlingtonva-permits')!, sourceAttribution('odata-arlingtonva-permits', 'es')!]) expect(l).not.toMatch(/—|–/);
    expect(sourceLabel('odata-arlingtonva-permits')).toBe('Arlington County, VA open data: building permits');
    expect(sourceLabel('odata-arlingtonva-permits', 'es')).toBe('Datos abiertos de Arlington County, VA: permisos de construcción');
    expect(sourceLabel('socrata-nyc-hpd-heat', 'es')).toBe('Datos abiertos de New York City: órdenes de calefacción y agua caliente de HPD');
  });
});

describe('the Arlington notice on the feed card (EN and ES), and nowhere else', () => {
  const card = (source: string, lang: 'en' | 'es') =>
    renderToStaticMarkup(createElement(BriefBlock, { item: { source, kind: 'permit', subtype: 'permit', title: 'Permit in Arlington County: kitchen remodel', summary: 'Alteration | 2100 N VERNON ST', label: 'coming_soon', trade: 'electrical', url: arlingtonVaRecordUrl('B26001'), occurredAt: '2026-12-01T14:30:00Z' }, lang }));
  it('shows it under the source line for an Arlington record', () => {
    const en = card('odata-arlingtonva-permits', 'en');
    expect(en).toContain('data-testid="brief-attribution"');
    expect(en).toContain('Arlington County Data API was used for this purpose, but it is not endorsed or certified by Arlington County.');
    const es = card('odata-arlingtonva-permits', 'es');
    expect(es).toContain('Usamos la API de datos del Condado de Arlington');
    expect(es.indexOf('brief-source')).toBeLessThan(es.indexOf('brief-attribution'));
  });
  it('prints nothing new for any other source (same markup as before)', () => {
    expect(card('socrata-chicago-permits', 'en')).not.toContain('brief-attribution');
    expect(card('arcgis-arlington-permits', 'es')).not.toContain('brief-attribution');
  });
});

describe('the Arlington notice on the trade pages and the mobile card (EN and ES)', () => {
  it('the public trade page row prints it under the source line', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/for/[trade]/page.tsx', 'utf8');
    expect(src).toContain("import { sourceAttribution } from '@/lib/signals/source-attribution';");
    expect(src).toMatch(/\{sourceAttribution\(item\.source\) \? <p className="mt-1 text-sm text-muted">\{sourceAttribution\(item\.source\)\}<\/p> : null\}/);
  });
  it('the mobile card carries it in the member\'s language, and only for Arlington', async () => {
    const { buildAlerts } = await import('@/lib/mobile/feed');
    const row = (id: number, source: string) => ({
      id, status: 'new', distance_mi: 1, draft: null, created_at: '2026-12-03T12:00:00Z',
      signal: { id, source, kind: 'permit', subtype: 'permit', title: 'Permit in Arlington County: kitchen remodel', summary: 'Alteration | 2100 N VERNON ST', url: arlingtonVaRecordUrl('B1'), city: 'Arlington County', state: 'VA', county: null, zip: null, severity: 1, categories: ['electrical'], occurred_at: '2026-12-01T14:30:00Z', expires_at: null },
    });
    const deps = (lang: 'en' | 'es') => ({ userId: 'u1', locked: false, db: {} as never, admin: {} as never, siteUrl: 'https://localholler.com', now: NOW.getTime(), lang });
    const en = await buildAlerts([row(1, 'odata-arlingtonva-permits'), row(2, 'socrata-chicago-permits')] as never, deps('en'));
    expect(en[0].brief.attribution).toBe(ARLINGTONVA_ATTRIBUTION);
    expect(en[1].brief.attribution).toBeUndefined();
    const es = await buildAlerts([row(1, 'odata-arlingtonva-permits')] as never, deps('es'));
    expect(es[0].brief.attribution).toMatch(/^Usamos la API de datos del Condado de Arlington/);
    expect(es[0].brief.attribution).toContain(ARLINGTONVA_ATTRIBUTION);
  });
});

// ---- 5. Philadelphia 311 readiness (no code change) -------------------------------------------------------------------------------
describe('Philadelphia 311 (carto-phl-311) is ready for HOLLER_PHL_311_ENABLED', () => {
  const PHL = CARTO_DATASETS.find((d) => d.id === 'carto-phl-311')!;
  it('on probation, behind its switch, no address or free text column', () => {
    expect(PHL.probation).toBe(true);
    expect(PHL.flag).toBe('HOLLER_PHL_311_ENABLED');
    expect(PHL.columns).toEqual(['service_request_id', 'requested_datetime', 'service_name', 'status', 'zipcode']);
  });
  it('the trades its request types map to (shared 311 rules)', () => {
    const cfg = toParseConfig(PHL);
    const map = (t: string) => categorize(cfg, t, {}).categories.sort();
    expect(PHL_311_TYPE_KEYWORDS).toEqual(['RODENT', 'INFEST', 'PEST', 'GRAFFITI', 'DUMP', 'DEBRIS', 'JUNK', 'BULK', 'HEAT', 'SEWER', 'MOLD', 'VACANT', 'WEED', 'OVERGROWN']);
    expect(map('Rodent Complaint')).toEqual(['pest-control']);
    expect(map('Infestation Residential')).toEqual(['pest-control']);
    expect(map('Graffiti Removal')).toEqual(['cleaning', 'painting']);
    expect(map('Illegal Dumping')).toEqual(['junk-removal']);
    expect(map('Vacant Lot Clean-Up')).toEqual(['landscaping', 'lawn-care']);
    expect(map('Vacant House or Commercial')).toEqual(['general-contractor', 'handyman']);
    expect(map('No Heat (Residential)')).toEqual(['hvac', 'plumbing']);
    expect(map('Sewer Backup')).toEqual(['plumbing']);
    expect(map('Tree Dangerous')).toEqual(['tree-service']);
  });
});
