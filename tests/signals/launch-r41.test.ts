// Round 41: launch data for New York, Chicago, Philadelphia and the DC area (Dec 2). Live facts these tests pin were read on 2026-12-01
// (read-only SELECTs on holler_source_health, holler_signals, holler_source_samples, holler_scan_runs):
//   - arcgis-dc-311 "healthy, 38 new" and arcgis-arlington-permits / arcgis-dc-occupancy-permits "healthy" with rows seen, but holler_signals
//     had ZERO rows of any of them; holler_source_samples had 1,000 / 152 / 1,332 rows of them. Cause: probation (samples only), and the
//     health row counts samples as new rows. arcgis-arlington-permits is Arlington, TEXAS.
//   - socrata-montgomery-violations: 17 failures with "expected date_inspected, violation_category; the dataset now has: date_assigned, ..."
//     (written by the code before PR #48; main reads inspection_date since then).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeDb } from '../ops/fakedb';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { runScan, missingEnvFor } from '@/lib/signals/run';
import { metroFor } from '@/lib/geo/metros';
import { planHealth, renderHealthEmail, type HealthRun } from '@/lib/email/health';
import { probationHealthBlock, probationHealthLines, probationHealthSplitEnabled } from '@/lib/signals/probation-health';
import { CARTO_DATASETS, PHL_311_FLAG, phl311TypeWhere } from '@/lib/signals/adapters/carto-datasets';
import { buildCartoAdapter, buildCartoSql, cartoRefusedLine, parseCartoReport } from '@/lib/signals/adapters/carto';
import { SOCRATA_DATASETS } from '@/lib/signals/adapters/socrata-datasets';
import { socrataSelectColumns } from '@/lib/signals/adapters/socrata';
import { cartoCoverageEnabled } from '@/lib/signals/carto-coverage-switch';
import type { Db } from '@/lib/signals/store';
import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';

vi.mock('server-only', () => ({}));
afterEach(() => vi.unstubAllEnvs());

const NOW = new Date('2026-12-01T19:00:00Z');
const adapterOf = (id: string) => ALL_ADAPTERS.find((a) => a.id === id)!;
const PHL311 = CARTO_DATASETS.find((d) => d.id === 'carto-phl-311')!;
const PHLPERMITS = CARTO_DATASETS.find((d) => d.id === 'carto-phl-permits')!;

// ---- 1. Root cause: "healthy with new rows" but nothing in holler_signals ------------------------------------------------------------
describe('1. a probation source reads healthy with new rows while holler_signals stays empty (the cause, pinned)', () => {
  const row = (id: string, i: number): SignalInput => ({
    source: id, externalId: `r41-${i}`, kind: 'civic', title: '311 request in Washington: Illegal Dumping', summary: 'Illegal Dumping | OPEN',
    categories: ['junk-removal'], severity: 1, occurredAt: '2026-12-01T17:00:00Z', lat: 38.905, lon: -77.012, city: 'Washington', state: 'DC',
  });

  it('a scan of arcgis-dc-311 writes samples, counts them as new in health, and writes nothing to holler_signals', async () => {
    const f = new FakeDb({ holler_source_samples: [], holler_source_health: [] });
    const dc311: Adapter = { ...adapterOf('arcgis-dc-311'), fetch: async () => [row('arcgis-dc-311', 1), row('arcgis-dc-311', 2), row('arcgis-dc-311', 3)] };
    expect(dc311.probation).toBe(true);
    const r = await runScan({ now: NOW, adapters: [dc311], fetchImpl: (async () => new Response('[]')) as typeof fetch }, f as unknown as Db);
    expect(r.sources.find((s) => s.id === 'arcgis-dc-311')).toMatchObject({ status: 'ok', inserted: 3 });
    expect(f.tables.holler_source_samples.filter((s) => s.source === 'arcgis-dc-311')).toHaveLength(3);
    expect(f.tables.holler_signals ?? []).toEqual([]);
    const h = (f.tables.holler_source_health ?? []).find((x) => x.source === 'arcgis-dc-311');
    expect(h).toMatchObject({ status: 'healthy', rows_new_last_run: 3 });
  });

  it('the three feeds of the report: DC 311 and Arlington permits are on probation; DC certificates of occupancy and the Philadelphia permits and violations are live (PR #46)', () => {
    expect(adapterOf('arcgis-dc-311').probation).toBe(true);
    expect(adapterOf('arcgis-arlington-permits').probation).toBe(true);
    for (const id of ['arcgis-dc-occupancy-permits', 'carto-phl-permits', 'carto-phl-violations']) expect(adapterOf(id).probation, id).toBeFalsy();
  });

  it('arcgis-arlington-permits is Arlington, Texas: it counts for Dallas-Fort Worth, never for the DC area launch', () => {
    const ds = ALL_ADAPTERS.find((a) => a.id === 'arcgis-arlington-permits')!;
    expect(ds.label).toMatch(/Arlington/);
    expect(metroFor(32.7357, -97.1081, 'TX')).toBe('dallas-fort-worth');
  });
});

// ---- 2. The fix: the health email says which sources are samples only ------------------------------------------------------------------
describe('2. HOLLER_PROBATION_HEALTH_SPLIT_ENABLED: the health email names the probation sources and their samples', () => {
  const runs: HealthRun[] = [
    { source: 'arcgis-dc-311', started_at: '2026-12-01T18:15:01Z', fetched: 164, inserted: 38, error: null },
    { source: 'arcgis-dc-311', started_at: '2026-12-01T15:15:01Z', fetched: 159, inserted: 17, error: null },
    { source: 'arcgis-arlington-permits', started_at: '2026-12-01T07:00:07Z', fetched: 35, inserted: 20, error: null },
    { source: 'arcgis-arlington-permits', started_at: '2026-11-29T07:00:07Z', fetched: 35, inserted: 9, error: null }, // older than 24 h
    { source: 'socrata-chicago-311', started_at: '2026-12-01T18:30:03Z', fetched: 361, inserted: 268, error: null },
  ];
  const adapters = ['arcgis-dc-311', 'arcgis-arlington-permits', 'socrata-chicago-311'].map((id) => ({ id, label: id, kind: 'civic', cadenceMinutes: 180 }));
  const counts = { newSignups24h: 0, activeSubscribers: 0, trialing: 0, usersEmailed24h: 0 };

  it('off by default; on only for 1, true, on or yes', () => {
    expect(probationHealthSplitEnabled(undefined)).toBe(false);
    for (const v of ['', '0', 'off', 'no', 'false']) expect(probationHealthSplitEnabled(v)).toBe(false);
    for (const v of ['1', 'true', ' ON ', 'yes']) expect(probationHealthSplitEnabled(v)).toBe(true);
  });

  it('the block counts 24 h samples per probation source only (a live source and an older run never count)', () => {
    const b = probationHealthBlock({ probationIds: ['arcgis-dc-311', 'arcgis-arlington-permits', 'carto-phl-311'], runs, now: NOW });
    expect(b.wrote).toEqual([['arcgis-dc-311', 55], ['arcgis-arlington-permits', 20]]);
    expect(b.samples24h).toBe(75);
    const text = probationHealthLines(b).join('\n');
    expect(text).toContain('arcgis-dc-311 (55)');
    expect(text).toMatch(/never stored as records/);
    expect(text).not.toMatch(/—|\blead/i);
  });

  it('email: absent block = the email exactly as before; present = an "On probation" block and the 24 h total split', () => {
    const report = planHealth({ adapters, runs, counts, now: NOW });
    const before = renderHealthEmail(report);
    expect(before.text).not.toContain('On probation');
    const withBlock = renderHealthEmail({ ...report, probation: probationHealthBlock({ probationIds: ['arcgis-dc-311', 'arcgis-arlington-permits'], runs, now: NOW }) });
    expect(withBlock.text).toContain('On probation (samples only, reach no member)');
    expect(withBlock.text).toMatch(/new \(75 of them probation samples, not records\)/);
    expect(withBlock.subject).toBe(before.subject);
    // Off: byte for byte what it was.
    expect(renderHealthEmail({ ...report, probation: null })).toEqual(before);
  });
});

// ---- 3. Montgomery violations: every requested column is in the portal's own list -------------------------------------------------------
describe('3. socrata-montgomery-violations reads the renamed columns', () => {
  // The portal's list as the failing run printed it (cut at "disposit"), and the rest from the live column list (feed-repair-1201.test.ts).
  const FROM_ERROR = ['date_assigned', 'date_closed', 'date_filed', 'inspection_date', 'service_request_created_date', 'violation_id', 'action', 'case_number', 'city', 'code_reference', 'condition', 'corrected'];
  const MONT = SOCRATA_DATASETS.find((d) => d.id === 'socrata-montgomery-violations')!;
  it('no old name is requested, and every requested name that sorts before "disposition" is in the error list', () => {
    const cols = [...socrataSelectColumns(MONT), MONT.dateField];
    expect(cols).not.toContain('date_inspected');
    expect(cols).not.toContain('violation_category');
    expect(cols).not.toContain('date_corrected');
    for (const c of cols.filter((x) => x < 'disposition')) expect(FROM_ERROR, c).toContain(c);
    expect(MONT.idField).toBe('violation_id');
    expect(MONT.dateField).toBe('inspection_date');
  });
});

// ---- 4. Philadelphia 311 (carto-phl-311) -------------------------------------------------------------------------------------------------
describe('4. carto-phl-311: probation, default-off switch, privacy, schema mismatch', () => {
  const ctx = (fetchImpl: typeof fetch, log: string[]): AdapterContext =>
    ({ fetch: fetchImpl, since: new Date('2026-11-30T19:00:00Z'), now: NOW, log: (l: string) => log.push(l), env: {} }) as unknown as AdapterContext;

  it('on probation, schema-unverified, and switched off unless HOLLER_PHL_311_ENABLED is on', () => {
    expect([PHL311.probation, PHL311.schemaUnverified, PHL311.flag]).toEqual([true, true, PHL_311_FLAG]);
    const a = adapterOf('carto-phl-311');
    expect(a.enabled?.()).toBe(false);
    expect(missingEnvFor(a)).toContain('HOLLER_PHL_311_ENABLED');
    vi.stubEnv('HOLLER_PHL_311_ENABLED', '1');
    expect(a.enabled?.()).toBe(true);
    expect(missingEnvFor(a)).not.toContain('HOLLER_PHL_311_ENABLED');
  });

  it('the SQL names no address, free text, media or person column, and narrows to trade words (TREE as a word start, never inside STREET)', () => {
    const sql = buildCartoSql(PHL311, new Date('2026-11-30T19:00:00Z'), NOW);
    expect(sql).toMatch(/^SELECT service_request_id, requested_datetime, service_name, status, zipcode, ST_Y\(the_geom\) AS lat, ST_X\(the_geom\) AS lon FROM public_cases_fc WHERE /);
    for (const c of ['address', 'subject', 'status_notes', 'description', 'media_url', 'agency_responsible']) expect(sql).not.toMatch(new RegExp(`\\b${c}\\b`));
    const where = phl311TypeWhere();
    expect(where).toContain("upper(service_name) LIKE '%DUMP%'");
    expect(where).toContain("upper(service_name) LIKE 'TREE%'");
    expect(where).not.toContain("'%TREE%'");
    expect(where).not.toContain("'%RAT%'");
    // Mirror the SQL LIKE on request type names: STREET types stay out.
    const like = (name: string) => where.split(' OR ').some((p) => new RegExp(`^${p.match(/'(.*)'/)![1].replace(/%/g, '.*')}$`).test(name.toUpperCase()));
    expect(like('Street Defect')).toBe(false);
    expect(like('Street Light Outage')).toBe(false);
    expect(like('Tree Dangerous')).toBe(true);
    expect(like('Illegal Dumping')).toBe(true);
    expect(like('No Heat (Residential)')).toBe(true);
    expect(like('Infestation Residential')).toBe(true);
  });

  it('a row becomes a 311 record: block-level point (3 decimals), no address, a trade from the shared 311 rules', () => {
    const rep = parseCartoReport({ rows: [
      { service_request_id: 17000001, requested_datetime: '2026-12-01T14:22:10Z', service_name: 'Illegal Dumping', status: 'Open', zipcode: '19121', lat: 39.981234, lon: -75.171876 },
      { service_request_id: 17000002, requested_datetime: '2026-12-01T15:01:00Z', service_name: 'Infestation Residential', status: 'Open', zipcode: '19143', lat: 39.945678, lon: -75.230111 },
    ] }, PHL311);
    expect(rep.items).toHaveLength(2);
    const [dump, pest] = rep.items;
    expect(dump.title).toMatch(/Philadelphia/);
    expect(dump.categories).toContain('junk-removal');
    expect(pest.categories).toContain('pest-control');
    expect([dump.lat, dump.lon]).toEqual([39.981, -75.172]);
    expect(`${dump.title} ${dump.summary}`).not.toMatch(/\d{3,5} [A-Z]/);
    expect(dump.state).toBe('PA');
    expect(dump.url).toBe(PHL311.sourceUrl);
  });

  it('a refused column list becomes ONE schema mismatch line naming the table\'s real columns (names only, from LIMIT 0)', async () => {
    const urls: string[] = [];
    const doFetch = (async (u: string | URL | Request) => {
      urls.push(decodeURIComponent(String(u)));
      if (urls.length === 1) return new Response(JSON.stringify({ error: ['column "service_name" does not exist'] }), { status: 400 });
      return new Response(JSON.stringify({ rows: [], fields: { cartodb_id: { type: 'number' }, the_geom: { type: 'geometry' }, service_request_id: { type: 'number' }, requested_datetime: { type: 'date' }, service_code: { type: 'string' }, status: { type: 'string' }, zipcode: { type: 'string' } } }));
    }) as typeof fetch;
    const log: string[] = [];
    const out = await buildCartoAdapter(PHL311).fetch(ctx(doFetch, log));
    expect(out).toEqual([]);
    expect(urls[1]).toContain('SELECT * FROM public_cases_fc LIMIT 0');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^error: schema mismatch: the portal refused the column list; expected service_name; the table now has: /);
    expect(log[0]).toContain('service_code');
    expect(log[0]).toContain('(carto-phl-311: HTTP 400; column service_name does not exist)');
  });

  it('rows without the id or date column: a schema mismatch line, not a quiet day', async () => {
    const doFetch = (async () => new Response(JSON.stringify({ rows: [{ objectid: 1, requested: '2026-12-01', service_name: 'Illegal Dumping', lat: 39.9, lon: -75.1 }] }))) as typeof fetch;
    const log: string[] = [];
    expect(await buildCartoAdapter(PHL311).fetch(ctx(doFetch, log))).toEqual([]);
    expect(log[0]).toMatch(/^error: schema mismatch: expected service_request_id, requested_datetime \(carto-phl-311: 0 of 1 rows parsed; columns seen: /);
  });

  it('the live Philadelphia feeds keep their old behaviour: a 400 is one plain line and no extra request', async () => {
    const urls: string[] = [];
    const doFetch = (async (u: string | URL | Request) => {
      urls.push(String(u));
      return new Response('{"error":["x"]}', { status: 400 });
    }) as typeof fetch;
    const log: string[] = [];
    await buildCartoAdapter(PHLPERMITS).fetch(ctx(doFetch, log));
    expect(urls).toHaveLength(1);
    expect(log).toEqual(['carto-phl-permits: HTTP 400']);
  });

  it('cartoRefusedLine without a readable column list says why', () => {
    expect(cartoRefusedLine({ id: 'carto-phl-311' }, { names: null, why: 'timed out' }, ['service_name'], '')).toBe(
      'error: schema mismatch: the portal refused the column list (carto-phl-311: HTTP 400; column list not readable: timed out)',
    );
  });
});

// ---- 5. Coverage: Philadelphia counts like Chicago only with HOLLER_CARTO_COVERAGE_ENABLED -----------------------------------------------
describe('5. HOLLER_CARTO_COVERAGE_ENABLED: Philadelphia counts as covered the way Chicago does', () => {
  const PHL = { lat: 39.9523, lon: -75.1638, state: 'PA' };
  const CENTRES = { 'new-york': { lat: 40.7143, lon: -74.006, state: 'NY' }, chicago: { lat: 41.85, lon: -87.65, state: 'IL' }, philadelphia: PHL, 'washington-dc': { lat: 38.8951, lon: -77.0364, state: 'DC' } };
  async function load(on: boolean) {
    vi.resetModules();
    vi.stubEnv('HOLLER_CARTO_COVERAGE_ENABLED', on ? '1' : '');
    const cap = await import('@/lib/signals/capabilities');
    const cov = await import('@/lib/check/coverage');
    return { cap, cov };
  }

  it('switch reader: off unless 1, true, on or yes', () => {
    expect(cartoCoverageEnabled(undefined)).toBe(false);
    expect(cartoCoverageEnabled('1')).toBe(true);
    expect(cartoCoverageEnabled('0')).toBe(false);
  });

  it('off: nothing changes (Philadelphia has no local feed, as on main)', async () => {
    const { cap, cov } = await load(false);
    expect(cap.enabledDatasets().some((d) => d.id.startsWith('carto-'))).toBe(false);
    expect(cov.isServedZip(PHL)).toBe(false);
    expect(cap.CITY_FEEDS['philadelphia-pa'] ?? []).not.toContain('permit');
  });

  it('on: the live Carto feeds count (never the probation ones), Philadelphia is served and its city page lists permits and code violations', async () => {
    const { cap, cov } = await load(true);
    const carto = cap.enabledDatasets().filter((d) => d.id.startsWith('carto-')).map((d) => d.id).sort();
    expect(carto).toEqual(['carto-phl-permits', 'carto-phl-violations']);
    expect(cov.isServedZip(PHL)).toBe(true);
    expect(cap.CITY_FEEDS['philadelphia-pa']).toEqual(expect.arrayContaining(['permit', 'violation']));
    expect(cov.localSourcesNear(PHL.lat, PHL.lon).map((s) => s.id)).toEqual(expect.arrayContaining(['carto-phl-permits', 'carto-phl-violations']));
  });

  it('on: every launch metro centre has a live local feed within 25 miles, and none of them counts a probation source', async () => {
    const { cap, cov } = await load(true);
    const live = new Set(cap.enabledDatasets().map((d) => d.id));
    for (const [id, c] of Object.entries(CENTRES)) {
      const near = cov.localSourcesNear(c.lat, c.lon);
      expect(near.length, id).toBeGreaterThan(0);
      for (const s of near) {
        expect(live.has(s.id), s.id).toBe(true);
        expect(adapterOf(s.id)?.probation, s.id).toBeFalsy();
      }
      expect(cov.isServedZip(c), id).toBe(true);
    }
  });
});
