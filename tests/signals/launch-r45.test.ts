/**
 * Round 45 launch data: NYC HPD heat and hot water live behind HOLLER_NYC_HEAT_LIVE, DC 311 live behind HOLLER_DC_311_LIVE, the Montgomery
 * County violations filter (regression), Arlington County VA permits on probation behind HOLLER_ARLINGTONVA_PERMITS_ENABLED (with the
 * county's required attribution), and Philadelphia 311 readiness. The switch-off snapshot is tests/signals/launch-r45-snapshot.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOCRATA_DATASETS, type SocrataDataset } from '@/lib/signals/adapters/socrata-datasets';
import { ARCGIS_DATASETS } from '@/lib/signals/adapters/arcgis-datasets';
import { buildSocrataAdapter, buildSocrataQuery, parseSocrataReport, socrataSelectColumns } from '@/lib/signals/adapters/socrata';
import { HPD_HEAT_WHERE, montgomeryUncorrected } from '@/lib/signals/adapters/viol-datasets';
import { HPD_SEASON_NOTES, NYC_HPD_HEAT_SOURCE, hpdFactsOf, withHpdNotes } from '@/lib/signals/hpd-orders';
import { labelFor, ruleFor } from '@/lib/signals/lead-rules';
import { markRepeats } from '@/lib/signals/repeat-marks';
import { sanitizeSample } from '@/lib/signals/samples';
import { dc311Live, nycHeatLive } from '@/lib/signals/launch-switches';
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

describe('Montgomery County violations: the uncorrected rule is read in code (round 45 regression)', () => {
  it('the query no longer carries `corrected IS NULL` (it matched no row while the newest inspection, 2026-11-24, was in the window)', () => {
    const q = buildSocrataQuery(MONT, NOW);
    expect(q.get('$where')).toMatch(/^inspection_date > '/);
    expect(q.get('$where')).not.toMatch(/corrected/);
    expect(socrataSelectColumns(MONT)).toContain('corrected');
  });

  it('montgomeryUncorrected: blank or a future date is kept; today, past or unreadable is dropped', () => {
    const now = NOW.getTime();
    expect(montgomeryUncorrected(() => '', now)).toBe(true);
    expect(montgomeryUncorrected(() => '2026-12-20T00:00:00.000', now)).toBe(true);
    expect(montgomeryUncorrected(() => '2026-11-24T00:00:00.000', now)).toBe(false);
    expect(montgomeryUncorrected(() => '2026-12-03T00:00:00.000', now)).toBe(false);
    expect(montgomeryUncorrected(() => 'N/A', now)).toBe(false);
  });

  it('an uncorrected violation in the window is kept (the old server filter returned none of these)', () => {
    const r = parseSocrataReport([montRow(), montRow({ corrected: '2026-11-24T00:00:00.000' })], MONT, { now: NOW });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].categories).toContain('plumbing');
    expect(r.keptOut).toBe(1);
  });

  it('a run whose rows are all corrected says so (probation note), instead of "no rows in the last 30 days"', async () => {
    const logs: string[] = [];
    const body = [montRow({ corrected: '2026-11-24T00:00:00.000' }), montRow({ corrected: '2026-11-25T00:00:00.000' })];
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
    const items = await buildSocrataAdapter(MONT).fetch(ctx(fetch as never, logs));
    expect(items).toEqual([]);
    expect(logs.join('\n')).toContain('socrata-montgomery-violations: 2 rows read, all dropped by the keep rule (corrected date set)');
    const url = String((fetch.mock.calls[0] as unknown[])[0]);
    expect(decodeURIComponent(url)).not.toContain('IS NULL');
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
