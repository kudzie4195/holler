import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { missingEnvFor } from '@/lib/signals/run';
import { PROBATION_SOURCE_IDS, LABEL_PENDING_INTEGRATION, LAUNCH_R48_SOURCES, probationOverview } from '@/lib/signals/probation';
import { SOURCE_DEFAULTS } from '@/lib/signals/lead-rules';
import { R48_FLAGS, R48_FLAG_NAMES, r48SwitchOn } from '@/lib/signals/r48-switches';
import { ENV_KEYS } from '@/lib/env';
import { buildSocrataQuery, parseSocrataReport, socrataSelectColumns, extractLatLon } from '@/lib/signals/adapters/socrata';
import { SOCRATA_DATASETS, CONTACT_SPECS } from '@/lib/signals/adapters/socrata-datasets';
import {
  FACADE_TRADES, NYC_BOILERS, NYC_ELEVATORS, NYC_FACADES, NYS_SLA_PENDING, R48_FIXED_TITLES, facadeClass, slaOnPremises,
} from '@/lib/signals/adapters/r48-socrata-datasets';
import { PG_MOMENTUM_BASE, pgSocrataDisabled, resolvePgMomentum, buildPgMomentumAdapter } from '@/lib/signals/adapters/pgcounty-momentum';
import { resetArcgisFieldCache } from '@/lib/signals/adapters/arcgis';
import { ARLINGTONVA_MORE } from '@/lib/signals/adapters/odata-arlingtonva-more-config';
import { ARLINGTON_PORTAL, arlingtonSaleClass, parseSales, parseStopWork, findEndpoint, resetArlingtonPathCache, adapters as arlMore } from '@/lib/signals/adapters/odata-arlingtonva-more';
import { sourceAttribution } from '@/lib/signals/source-attribution';
import { DC_SALES, dcClassOf } from '@/lib/signals/adapters/sales-datasets';
import { parseSaleRows } from '@/lib/signals/adapters/sales';
import {
  buildCheckbookRequest, buildChicagoContractsQuery, checkbookRows, chicagoRows, contractRecords, contractSummary, contractTitle, contractTrades,
} from '@/lib/signals/adapters/contracts-ending';
import { CHICAGO_CONTRACTS_DS } from '@/lib/signals/adapters/contracts-ending-config';
import { FAIRFAX_SOURCE, isFairfaxBuilding, mapFairfaxHeader, parseFairfaxCsv } from '@/lib/signals/fairfax-upload';
import { runFairfaxUpload } from '@/lib/signals/fairfax-upload-service';
import { buildFairfaxUploadAdapter } from '@/lib/signals/adapters/upload-fairfax';
import { localizeTitle } from '@/lib/signals/title-i18n';
import { localizeSummary } from '@/lib/signals/summary-i18n';
import { sourceLabelLang } from '@/lib/signals/source-label-i18n';
import { briefFamilyOf } from '@/lib/signals/brief';
import { en } from '@/lib/i18n/en';
import { es } from '@/lib/i18n/es';
import { FakeDb } from '../ops/fakedb';
import { sanitizeSample } from '@/lib/signals/samples';
import { sanitizeContacts } from '@/lib/contacts/sanitize';
import type { AdapterContext } from '@/lib/signals/types';
import type { Db } from '@/lib/signals/store';
import { R48_NEW_SWITCHED_OFF } from './r48-ids';

const NOW = new Date('2026-12-04T15:00:00Z');
const PERSON = 'Zyxwvut Q Personname';
const asDb = (f: FakeDb) => f as unknown as Db;

function ctx(doFetch: typeof fetch, extra: Partial<AdapterContext> = {}): { c: AdapterContext; logs: string[] } {
  const logs: string[] = [];
  return { c: { since: new Date(NOW.getTime() - 86_400_000), now: NOW, fetch: doFetch, env: {}, log: (m) => logs.push(m), ...extra }, logs };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('round 48: every new source is registered, on probation, behind its own switch', () => {
  it('the ids, the probation set, the label exemption and the switches agree', () => {
    expect([...LAUNCH_R48_SOURCES].sort()).toEqual([...R48_NEW_SWITCHED_OFF].sort());
    const flags = new Set<string>();
    for (const id of R48_NEW_SWITCHED_OFF) {
      const a = ALL_ADAPTERS.find((x) => x.id === id);
      expect(a, id).toBeDefined();
      expect(a!.probation, id).toBe(true);
      expect(PROBATION_SOURCE_IDS.has(id), id).toBe(true);
      expect(LABEL_PENDING_INTEGRATION.includes(id), id).toBe(true);
      expect(SOURCE_DEFAULTS[id], id).toBeUndefined();
      expect(a!.enabled?.(), id).toBe(false);
      expect(missingEnvFor(a!, {}), id).toContain(a!.flag);
      expect(R48_FLAG_NAMES, id).toContain(a!.flag);
      flags.add(a!.flag!);
    }
    // One switch per source.
    expect(flags.size).toBe(R48_NEW_SWITCHED_OFF.length);
    for (const f of R48_FLAG_NAMES) expect(ENV_KEYS as readonly string[]).toContain(f);
  });

  it('a switch turns on its own source only', () => {
    vi.stubEnv(R48_FLAGS.nycFacades, 'on');
    for (const id of R48_NEW_SWITCHED_OFF) {
      const a = ALL_ADAPTERS.find((x) => x.id === id)!;
      expect(a.enabled?.(), id).toBe(id === 'socrata-nyc-facade-filings');
    }
    expect(r48SwitchOn('HOLLER_NOT_A_SWITCH', { HOLLER_NOT_A_SWITCH: '1' })).toBe(false);
    expect(r48SwitchOn(R48_FLAGS.dcSales, { [R48_FLAGS.dcSales]: 'nope' })).toBe(false);
  });

  it('the owner overview names where each one is promoted', () => {
    const rows = probationOverview(ALL_ADAPTERS, [], () => null).filter((r) => R48_NEW_SWITCHED_OFF.includes(r.id));
    expect(rows).toHaveLength(R48_NEW_SWITCHED_OFF.length);
    for (const r of rows) expect(r.promote, r.id).toMatch(r.id === 'socrata-nyc-boiler-defects' ? /^do not promote: volume count only/ : /lib\/signals\/(adapters\/)?[\w-]+\.ts/);
    expect(rows.find((r) => r.id === 'socrata-nyc-facade-filings')!.promote).toContain('r48-socrata-datasets.ts');
  });

  it('every new source has a family, a label in Spanish and Arlington keeps its attribution', () => {
    for (const id of R48_NEW_SWITCHED_OFF) {
      expect(briefFamilyOf({ source: id }), id).not.toBe('other');
      expect(sourceLabelLang(id, 'es'), id).toBeTruthy();
    }
    expect(sourceLabelLang('socrata-nyc-facade-filings', 'es')).not.toBe(sourceLabelLang('socrata-nyc-facade-filings', 'en'));
    for (const id of ['odata-arlingtonva-stop-work', 'odata-arlingtonva-sales']) {
      expect(sourceAttribution(id, 'en')).toContain('not endorsed or certified by Arlington County');
      expect(sourceAttribution(id, 'es')).toContain('Arlington County Data API was used');
    }
  });
});

// ---- NYC DOB NOW and SLA ----------------------------------------------------------------------------------------------------------

describe('NYC DOB NOW facades, boilers and elevators', () => {
  it('asks only for its columns, never a person column, and only unsafe or SWARMP filings', () => {
    const sel = socrataSelectColumns(NYC_FACADES);
    expect(sel.sort()).toEqual(['borough', 'filing_status', 'house_no', 'street_name', 'submitted_on', 'tr6_no']);
    for (const ds of [NYC_FACADES, NYC_BOILERS, NYC_ELEVATORS]) for (const c of socrataSelectColumns(ds)) expect(c, ds.id).not.toMatch(/qewi|owner|applicant|first_name|last_name|inspector/i);
    const where = buildSocrataQuery(NYC_FACADES, NOW).get('$where')!;
    expect(where).toContain("upper(filing_status) like '%UNSAFE%'");
    expect(where).toContain("upper(filing_status) like '%SWARMP%'");
    expect(facadeClass('UNSAFE')).toBe('unsafe');
    expect(facadeClass('SWARMP')).toBe('swarmp');
    expect(facadeClass('Safe with Repair and Maintenance Program')).toBe('swarmp');
    expect(facadeClass('SAFE')).toBeNull();
    expect(facadeClass('NO REPORT FILED')).toBeNull();
  });

  it('an unsafe facade is a block-level card for the facade trades, placed in its borough; a safe one is dropped', () => {
    const rows = [
      { tr6_no: 'TR6-1', submitted_on: '2026-12-01T00:00:00.000', filing_status: 'UNSAFE', house_no: '2318', street_name: 'BROADWAY', borough: 'MANHATTAN', qewi_name: PERSON, owner_name: PERSON },
      { tr6_no: 'TR6-2', submitted_on: '2026-12-01T00:00:00.000', filing_status: 'SAFE', house_no: '10', street_name: 'MAIN ST', borough: 'QUEENS' },
      { tr6_no: 'TR6-3', submitted_on: '2026-12-02T00:00:00.000', filing_status: 'SWARMP', house_no: '45', street_name: 'COURT ST', borough: 'BROOKLYN' },
    ];
    const r = parseSocrataReport(rows, NYC_FACADES);
    expect(r.items.map((i) => i.externalId)).toEqual(['TR6-1', 'TR6-3']);
    expect(r.keptOut).toBe(1);
    const [a, b] = r.items;
    expect(a.title).toBe('Façade inspection in New York City: unsafe');
    expect(b.title).toBe('Façade inspection in New York City: repairs needed');
    expect(localizeTitle(b.title, 'es', NYC_FACADES.id)).toBe('Inspección de fachada en New York City: se necesitan reparaciones');
    expect(R48_FIXED_TITLES.facadeUnsafe).toBe('unsafe');
    expect([...a.categories].sort()).toEqual([...FACADE_TRADES].sort());
    expect(a.severity).toBe(2);
    expect(a.summary ?? '').toMatch(/2300 block of BROADWAY/i);
    expect(JSON.stringify(r.items)).not.toContain('2318');
    expect(JSON.stringify(r.items)).not.toContain('Personname');
    expect(a.contacts).toBeUndefined();
    expect(a.data?.approxLocation).toBe(true);
    expect(a.lat).toBeCloseTo(40.783, 2);
    expect(b.lat).toBeCloseTo(40.678, 2);
  });

  it('a boiler defect carries no address and sits at the borough of its BIN; no defect, no card', () => {
    const rows = [
      { tracking_number: 'B1', inspection_date: '2026-11-30T00:00:00.000', defects_exist: 'Yes', report_status: 'Accepted', bin_number: '3012345', applicant_first_name: 'Zyxwvut', owner_last_name: 'Personname' },
      { tracking_number: 'B2', inspection_date: '2026-11-30T00:00:00.000', defects_exist: 'No', report_status: 'Accepted', bin_number: '1012345' },
      { tracking_number: 'B3', inspection_date: '2026-11-30T00:00:00.000', defects_exist: 'No', report_status: 'Failed', bin_number: '5012345' },
    ];
    const r = parseSocrataReport(rows, NYC_BOILERS);
    expect(r.items.map((i) => i.externalId)).toEqual(['B1', 'B3']);
    expect(r.items[0].categories.sort()).toEqual(['hvac', 'plumbing']);
    expect(r.items[0].title).toBe('Boiler inspection in New York City: defects found');
    expect(localizeTitle(r.items[0].title, 'es', NYC_BOILERS.id)).toBe('Inspección de caldera en New York City: se encontraron defectos');
    expect(r.items[0].lat).toBeCloseTo(40.678, 2); // Brooklyn (BIN 3...)
    expect(r.items[1].lat).toBeCloseTo(40.58, 2); // Staten Island (BIN 5...)
    expect(JSON.stringify(r.items)).not.toMatch(/Personname|Zyxwvut|3012345/);
  });

  it('an elevator defect is electrical and general contractor at block level', () => {
    const r = parseSocrataReport(
      [{ device_number: '1P123', inspection_date: '2026-11-29T00:00:00.000', defects_exist: 'Y', house_number: '150', street_name: 'W 34 ST', borough: 'MANHATTAN' }],
      NYC_ELEVATORS,
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0].externalId).toBe('1P123:2026-11-29T00:00:00.000');
    expect(r.items[0].categories.sort()).toEqual(['electrical', 'general-contractor']);
    expect(r.items[0].summary ?? '').toMatch(/100 block of W 34 ST/);
  });
});

describe('NY State SLA pending licences', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    serial_number: '1234567', received_date: '2026-11-28T00:00:00.000', county: 'KINGS', license_type: 'On-Premises Liquor', zip: '11201',
    dba: 'BAYOU GRILL', premises_name: 'BAYOU GRILL LLC', principal_name: PERSON, address: '123 COURT ST', ...over,
  });

  it('keeps on-premises licences in the five boroughs only, names the business privately and prints no address', () => {
    const r = parseSocrataReport([row(), row({ serial_number: '2', county: 'NASSAU' }), row({ serial_number: '3', license_type: 'Liquor Store' })], NYS_SLA_PENDING, { businessTagFix: false });
    expect(r.items.map((i) => i.externalId)).toEqual(['1234567']);
    const it0 = r.items[0];
    expect(it0.title).toBe(`New business in New York City: ${R48_FIXED_TITLES.slaPending}`);
    expect(it0.categories).toEqual(expect.arrayContaining(['signs-printing', 'janitorial-commercial', 'pest-control', 'hvac', 'security']));
    expect(`${it0.title} ${it0.summary}`).not.toMatch(/BAYOU|COURT ST|Personname/);
    expect(JSON.stringify(it0.contacts ?? [])).not.toContain('Personname');
    expect(JSON.stringify(it0)).not.toContain('123 COURT ST');
    expect(CONTACT_SPECS['socrata-nys-sla-pending']).toBe(NYS_SLA_PENDING.contacts);
    expect(socrataSelectColumns(NYS_SLA_PENDING)).not.toContain('principal_name');
    expect(buildSocrataQuery(NYS_SLA_PENDING, NOW).get('$where')).toContain("upper(county) in ('NEW YORK','KINGS','QUEENS','BRONX','RICHMOND')");
  });

  it('names the DBA when the row has one, through the business name rule; the premises name only when there is no DBA', () => {
    const one = (dba: string, prem: string) => parseSocrataReport([row({ dba, premises_name: prem })], NYS_SLA_PENDING, { businessTagFix: false }).items[0].contacts ?? [];
    const named = (dba: string, prem = 'ACME HOSPITALITY CORP') => one(dba, prem).map((c) => c.name);
    // Review D1-4: a DBA is a trade name: kept unless it reads as a person.
    expect(named('BAYOU GRILL', 'BAYOU GRILL LLC')).toEqual(['BAYOU GRILL']);
    expect(named('THE BROOKLYN TAVERN')).toEqual(['THE BROOKLYN TAVERN']);
    expect(named("JOE'S PIZZA")).toEqual(["JOE'S PIZZA"]);
    // A person-like DBA gives no name, and never falls back to the licensee.
    expect(named('JOHN SMITH', 'BAYOU GRILL LLC')).toEqual([]);
    expect(named('MARIA GARCIA', 'BAYOU GRILL LLC')).toEqual([]);
    expect(named('MARIA GARCIA PIZZA', 'BAYOU GRILL LLC')).toEqual([]);
    // A DBA that shares a word with a person licensee gives nothing.
    expect(named("SMITH'S TAVERN", 'JOHN SMITH')).toEqual([]);
    // No DBA: the licensee through the strict licence rule.
    expect(named('', 'BAYOU GRILL LLC')).toEqual(['BAYOU GRILL LLC']);
    expect(named('', 'JOHN SMITH')).toEqual([]);
    for (const c of [...one('BAYOU GRILL', 'X'), ...one('', 'BAYOU GRILL LLC')]) expect(c.role).toBe('business');
    // The write-time re-check (samples, store) keeps a trade name by the same rule, and still refuses a person.
    expect(sanitizeSample({ ...parseSocrataReport([row({ dba: 'BAYOU GRILL' })], NYS_SLA_PENDING, { businessTagFix: false }).items[0] }).contacts?.map((c) => c.name)).toEqual(['BAYOU GRILL']);
    expect(sanitizeContacts([{ role: 'business', name: 'JOHN SMITH', tradeName: true }])).toEqual([]);
    expect(sanitizeContacts([{ role: 'business', name: 'BAYOU GRILL' }])).toEqual([]);
  });

  it('a premises name that is a person is never kept as the business', () => {
    const r = parseSocrataReport([row({ dba: '', premises_name: 'John Smith' })], NYS_SLA_PENDING, { businessTagFix: false });
    expect(JSON.stringify(r.items)).not.toContain('John Smith');
  });

  it('on-premises words', () => {
    for (const t of ['On-Premises Liquor', 'Restaurant Wine', 'Tavern Wine', 'Eating Place Beer', 'Club Liquor', 'Hotel Liquor']) expect(slaOnPremises(t), t).toBe(true);
    for (const t of ['Off-Premises Beer', 'Liquor Store', 'Grocery Beer', 'Wholesale Beer', 'Winery', 'Temporary Permit']) expect(slaOnPremises(t), t).toBe(false);
  });

  it('a row with no point sits at its ZIP centroid, else its borough', () => {
    const p = extractLatLon({ zip: '', county: 'QUEENS' }, NYS_SLA_PENDING);
    expect(p?.approx).toBe(true);
    expect(p?.lat).toBeCloseTo(40.728, 2);
  });
});

// ---- Prince George's County --------------------------------------------------------------------------------------------------------

describe("Prince George's County Momentum layer", () => {
  const LAYER = { fields: [
    { name: 'OBJECTID', type: 'esriFieldTypeOID' }, { name: 'Permit_Number', type: 'esriFieldTypeString' }, { name: 'Issue_Date', type: 'esriFieldTypeDate' },
    { name: 'Permit_Type', type: 'esriFieldTypeString' }, { name: 'Work_Description', type: 'esriFieldTypeString' }, { name: 'Address', type: 'esriFieldTypeString' },
    { name: 'Status', type: 'esriFieldTypeString' }, { name: 'Owner_Name', type: 'esriFieldTypeString' }, { name: 'Applicant_Name', type: 'esriFieldTypeString' },
  ] };

  it('picks the id, date and text columns from the field list, never an owner or applicant column', () => {
    const r = resolvePgMomentum({ names: new Set(LAYER.fields.map((f) => f.name)), types: new Map(LAYER.fields.map((f) => [f.name, f.type])) });
    expect('ds' in r).toBe(true);
    if (!('ds' in r)) return;
    expect(r.ds.idField).toBe('Permit_Number');
    expect(r.ds.dateField).toBe('Issue_Date');
    expect(r.ds.textFields).toEqual(['Permit_Type', 'Work_Description']);
    expect(r.ds.addressFields).toEqual(['Address']);
    expect(JSON.stringify(r.ds)).not.toMatch(/Owner_Name|Applicant_Name/);
    const bad = resolvePgMomentum({ names: new Set(['OBJECTID', 'Foo']), types: new Map() });
    expect('problem' in bad && bad.problem).toMatch(/expected a permit number column .* and an issue date column/);
  });

  it('runs one field-list read and one query, and never runs while the old Socrata set is enabled', async () => {
    resetArcgisFieldCache();
    expect(pgSocrataDisabled()).toBe(true);
    expect(SOCRATA_DATASETS.find((d) => d.id === 'socrata-pgcounty-permits')!.verified).toBe(false);
    const urls: string[] = [];
    const doFetch = (async (u: string) => {
      urls.push(String(u));
      if (String(u).endsWith('?f=json')) return json(LAYER);
      return json({ features: [{ attributes: { Permit_Number: 'BRP-2026-1', Issue_Date: Date.parse('2026-12-02T15:00:00Z'), Permit_Type: 'Residential Mechanical', Work_Description: 'Replace furnace and AC', Address: '4512 Elm St', Status: 'Issued' }, geometry: { x: -76.9, y: 38.9 } }] });
    }) as unknown as typeof fetch;
    const { c, logs } = ctx(doFetch);
    const items = await buildPgMomentumAdapter().fetch(c);
    expect(logs.filter((l) => l.startsWith('error'))).toEqual([]);
    expect(urls[0]).toContain('Momentum_DPIE/MapServer/0?f=json');
    const q = new URL(urls[urls.length - 1]);
    expect(q.searchParams.get('outFields')).not.toMatch(/Owner|Applicant/);
    expect(items).toHaveLength(1);
    expect(items[0].categories).toContain('hvac');
    expect(items[0].source).toBe('arcgis-pgcounty-momentum-permits');
  });

  it('a layer without the columns is a schema mismatch that names its columns, and no query is sent', async () => {
    resetArcgisFieldCache();
    const urls: string[] = [];
    const doFetch = (async (u: string) => {
      urls.push(String(u));
      return json({ fields: [{ name: 'OBJECTID', type: 'esriFieldTypeOID' }, { name: 'CASE_NO', type: 'esriFieldTypeString' }] });
    }) as unknown as typeof fetch;
    const { c, logs } = ctx(doFetch);
    expect(await buildPgMomentumAdapter().fetch(c)).toEqual([]);
    expect(logs.join('\n')).toMatch(/error: schema mismatch: expected .*columns in the layer: CASE_NO, OBJECTID/);
    expect(urls).toHaveLength(1);
    expect(PG_MOMENTUM_BASE.probation).toBe(true);
  });
});

// ---- Arlington VA ------------------------------------------------------------------------------------------------------------------

describe('Arlington County VA stop work notices and sales', () => {
  /** A fetch that answers per path: 'hang' never answers (until the request is aborted), a number waits that many ms first. */
  function pathFetch(plan: Record<string, 'hang' | 404 | number>, urls: string[] = []) {
    return (async (u: string, init?: RequestInit) => {
      urls.push(String(u));
      const path = new URL(String(u)).pathname;
      const step = plan[path] ?? 404;
      if (step === 404) return new Response('', { status: 404 });
      return new Promise<Response>((resolve, reject) => {
        const sig = init?.signal;
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
        if (sig?.aborted) return fail();
        sig?.addEventListener('abort', fail);
        if (step !== 'hang') setTimeout(() => resolve(json({ value: [{ noticeNbr: 'SW-1', issuedDate: '2026-12-01T00:00:00' }] })), step);
      });
    }) as unknown as typeof fetch;
  }

  it('probes every path at once; a slow but correct later path wins, and is remembered', async () => {
    resetArlingtonPathCache();
    const urls: string[] = [];
    const doFetch = pathFetch({ '/api/Permit/StopWorkOrder': 'hang', '/api/Permit/StopWorkOrderUnsafeBuildingNotice': 404, '/api/CodeEnforcement/StopWorkOrder': 120 }, urls);
    const { c } = ctx(doFetch);
    const t0 = Date.now();
    const found = await findEndpoint(c, ARLINGTONVA_MORE.stopWork, 400);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect('base' in found && found.base).toBe('https://datahub-v2.arlingtonva.us/api/CodeEnforcement/StopWorkOrder');
    expect(urls).toHaveLength(3);
    const again: string[] = [];
    const found2 = await findEndpoint(ctx(pathFetch({ '/api/CodeEnforcement/StopWorkOrder': 1 }, again)).c, ARLINGTONVA_MORE.stopWork, 400);
    expect('base' in found2 && found2.base).toContain('/api/CodeEnforcement/StopWorkOrder');
    expect(again).toHaveLength(1);
    resetArlingtonPathCache();
  });

  it('the first path in candidate order wins when two answer', async () => {
    resetArlingtonPathCache();
    const found = await findEndpoint(ctx(pathFetch({ '/api/Permit/StopWorkOrder': 150, '/api/CodeEnforcement/StopWorkOrder': 1 })).c, ARLINGTONVA_MORE.stopWork, 400);
    expect('base' in found && found.base).toBe('https://datahub-v2.arlingtonva.us/api/Permit/StopWorkOrder');
    resetArlingtonPathCache();
  });

  it('a hanging host still says which paths were tried, inside the probe time', async () => {
    resetArlingtonPathCache();
    const t0 = Date.now();
    const found = await findEndpoint(ctx(pathFetch({ '/api/Permit/StopWorkOrder': 'hang', '/api/Permit/StopWorkOrderUnsafeBuildingNotice': 'hang', '/api/CodeEnforcement/StopWorkOrder': 'hang' })).c, ARLINGTONVA_MORE.stopWork, 300);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect('tried' in found && found.tried).toEqual(['/api/Permit/StopWorkOrder (timeout)', '/api/Permit/StopWorkOrderUnsafeBuildingNotice (timeout)', '/api/CodeEnforcement/StopWorkOrder (timeout)']);
  });

  it('no path answering is a schema mismatch that lists the paths tried', async () => {
    resetArlingtonPathCache();
    const doFetch = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    const { c, logs } = ctx(doFetch);
    expect(await arlMore[0].fetch(c)).toEqual([]);
    expect(logs[0]).toMatch(/^error: schema mismatch: no endpoint answered with readable rows; tried \/api\/Permit\/StopWorkOrder \(HTTP 404\)/);
  });

  it('a stop work notice is a block-level card; owner columns are never read', () => {
    const rows = [
      { noticeNbr: 'SW-1', issuedDate: '2026-12-01T00:00:00', noticeTypeName: 'Unsafe Building', streetAddressText: '2100 N Glebe Rd', propertyOwnerName: PERSON, latitudeCrd: 38.89123, longitudeCrd: -77.11789 },
      { noticeNbr: 'SW-2', issuedDate: '2026-12-02T00:00:00', noticeTypeName: 'Stop Work Order', streetAddressText: '55 S Fillmore St' },
    ];
    const r = parseStopWork(rows);
    // Review P2: never a link to the raw API answer (it can carry owner columns): the county portal.
    for (const it of r.items) expect(it.url).toBe(ARLINGTON_PORTAL);
    expect(r.items.map((i) => i.title)).toEqual(['Code violation in Arlington County: unsafe building notice', 'Code violation in Arlington County: stop work order']);
    expect(r.items[0].summary).toBe('2100 block of N Glebe Rd');
    expect(r.items[0].lat).toBe(38.891);
    expect(r.items[0].categories).toEqual(['general-contractor', 'restoration', 'junk-removal']);
    expect(JSON.stringify(r.items)).not.toMatch(/Personname|2100 N Glebe/);
  });

  it('a sale keeps a price band and the block, never the price, the buyer or the seller', () => {
    const rows = [
      { salesHistoryKey: '901', saleDate: '2026-11-20T00:00:00', saleAmt: 845000, propertyClassTypeDsc: 'Single Family Detached', propertyStreetAddressText: '3412 N Lakewood Ave', granteeName: PERSON, grantorName: PERSON },
      { salesHistoryKey: '902', saleDate: '2026-11-20T00:00:00', saleAmt: 10, propertyClassTypeDsc: 'Single Family Detached', propertyStreetAddressText: '1 Main St' },
      { salesHistoryKey: '903', saleDate: '2026-11-21T00:00:00', saleAmt: 500000, propertyClassTypeDsc: 'Vacant Land', propertyStreetAddressText: '2 Main St' },
    ];
    const r = parseSales(rows);
    expect(r.items[0]?.url).toBe(ARLINGTON_PORTAL);
    for (const a of arlMore) expect(a.sourceUrl, a.id).toBe(ARLINGTON_PORTAL);
    expect(r.items).toHaveLength(1);
    expect(r.dropped).toBe(2);
    expect(r.items[0].title).toBe('Home sold in Arlington County, VA');
    expect(r.items[0].summary).toBe('Price band: $500k–$1M | Single-family home | 3400 block of N Lakewood Ave');
    expect(r.items[0].categories).toEqual(['moving', 'painting', 'cleaning', 'handyman']);
    expect(JSON.stringify(r.items)).not.toMatch(/845|Personname|3412/);
    expect(localizeSummary(r.items[0].summary, 'es', 'odata-arlingtonva-sales')).toContain('cuadra 3400 de N Lakewood Ave');
    expect(arlingtonSaleClass('Condominium')).toBe('condo');
    expect(arlingtonSaleClass('Garden Apartment')).toBe('multi_family');
    expect(arlingtonSaleClass('something else')).toBeNull();
  });
});

// ---- DC sales ------------------------------------------------------------------------------------------------------------------------

describe('DC sales (ITSPE)', () => {
  it('residential classes only, block level, no owner column asked for', () => {
    expect(DC_SALES.columns.join(',')).not.toMatch(/OWN|ADDRESS1|MAIL/i);
    expect(dcClassOf('012')).toBe('residential_single');
    expect(dcClassOf('17')).toBe('condo');
    expect(dcClassOf('025')).toBe('multi_family');
    expect(dcClassOf('041')).toBeNull();
    expect(dcClassOf('191')).toBeNull();
    const r = parseSaleRows([{ OBJECTID: 77, SALEDATE: Date.parse('2026-11-25T00:00:00Z'), SALEPRICE: 640000, USECODE: '011', PREMISEADD: '1517 CORCORAN ST NW', PREMISEZIP: '20009', OWNERNAME: PERSON }], DC_SALES, NOW);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].summary).toMatch(/1500 block of Corcoran St/); // The DC quadrant (NW) is cut by the shared address rule; the ZIP centroid places the row.
    expect(JSON.stringify(r.items)).not.toMatch(/1517|Personname|640/);
    const a = ALL_ADAPTERS.find((x) => x.id === 'arcgis-dc-sales')!;
    expect(a.flag).toBe('HOLLER_DC_SALES_ENABLED');
  });
});

// ---- Contracts -----------------------------------------------------------------------------------------------------------------------

describe('Work coming: city service contracts that end in 30 to 180 days', () => {
  it('names a trade only for a service contract', () => {
    expect(contractTrades('LANDSCAPE MAINTENANCE SERVICES')?.categories).toEqual(['landscaping', 'lawn-care']);
    expect(contractTrades('JANITORIAL SERVICES FOR DFSS')?.label).toBe('Commercial cleaning');
    expect(contractTrades('HVAC PREVENTIVE MAINTENANCE')?.categories).toEqual(['hvac']);
    expect(contractTrades('SNOW REMOVAL AT O HARE')?.categories).toEqual(['snow-removal']);
    expect(contractTrades('ROCK SALT SUPPLY')).toBeNull();
    expect(contractTrades('HVAC EQUIPMENT PARTS')).toBeNull();
    expect(contractTrades('SOFTWARE LICENSES')).toBeNull();
  });

  it('Chicago: the window is 30 to 180 days out, the highest revision wins, a person vendor is never printed', () => {
    const q = buildChicagoContractsQuery(NOW);
    expect(q.get('$where')).toBe("end_date >= '2027-01-03T00:00:00' AND end_date <= '2027-06-02T23:59:59'");
    expect(q.get('$select')).not.toMatch(/address|phone|email|contact/);
    const rows = chicagoRows([
      { purchase_order_contract_number: '1001', revision_number: '0', purchase_order_description: 'LANDSCAPE MAINTENANCE', vendor_name: 'ACME GROUNDS INC', start_date: '2024-01-01T00:00:00.000', end_date: '2026-12-20T00:00:00.000' },
      { purchase_order_contract_number: '1001', revision_number: '2', purchase_order_description: 'LANDSCAPE MAINTENANCE', vendor_name: 'ACME GROUNDS INC', start_date: '2024-01-01T00:00:00.000', end_date: '2027-03-31T00:00:00.000' },
      { purchase_order_contract_number: '1002', revision_number: '0', purchase_order_description: 'PEST CONTROL SERVICES', vendor_name: 'John Smith', start_date: '2025-01-01T00:00:00.000', end_date: '2027-02-28T00:00:00.000' },
      { purchase_order_contract_number: '1003', revision_number: '0', purchase_order_description: 'PEST CONTROL SERVICES', vendor_name: 'BUGS LLC', start_date: '2025-01-01T00:00:00.000', end_date: '2028-02-28T00:00:00.000' },
    ])!;
    const r = contractRecords(rows, { ...CHICAGO_CONTRACTS_DS, recordUrl: (id) => `https://x/${id}` }, NOW);
    expect(r.items.map((i) => i.externalId)).toEqual(['1001', '1002']);
    expect(r.items[0].title).toBe('City contract ending in Chicago: Landscaping');
    expect(r.items[0].summary).toBe('contract ends 2027-03-31 | the work usually goes back out to bid | vendor: ACME GROUNDS INC');
    expect(r.items[0].kind).toBe('contract');
    expect(r.items[0].expiresAt).toBe('2027-03-31T23:59:59.000Z');
    expect(r.items[1].summary).toBe('contract ends 2027-02-28 | the work usually goes back out to bid');
    expect(JSON.stringify(r.items)).not.toContain('John Smith');
  });

  it('says the same thing in Spanish, and never promises a win', () => {
    const title = contractTitle('Chicago', 'Landscaping');
    expect(localizeTitle(title, 'es', 'contracts-chicago-ending')).toMatch(/^Contrato de la ciudad por terminar en Chicago: /);
    expect(localizeTitle(title, 'es', 'contracts-chicago-ending')).not.toContain('Landscaping');
    const sum = contractSummary('2027-03-31', 'ACME GROUNDS INC');
    expect(localizeSummary(sum, 'es', 'contracts-chicago-ending')).toBe('el contrato termina el 31 mar 2027 | el trabajo suele volver a licitarse | proveedor: ACME GROUNDS INC');
    expect(`${title} ${sum}`).not.toMatch(/\bleads?\b|guarantee|you will win|they need you|knock doors|canvass/i);
  });

  it('NYC: the Checkbook request names only safe columns and the reader takes its transactions', () => {
    const req = buildCheckbookRequest(NOW);
    expect(req).toContain('<type_of_data>Contracts</type_of_data>');
    expect(req).toContain('<start>2027-01-03</start><end>2027-06-02</end>');
    expect(req).not.toMatch(/address|contact|phone|email/i);
    const xml = '<?xml version="1.0"?><response><status><result>success</result></status><result_records><contract_transactions>'
      + '<transaction><contract_id>CT1-1</contract_id><prime_vendor>CLEAN CO &amp; SONS INC</prime_vendor><purpose>JANITORIAL SERVICES</purpose><agency>DCAS</agency><start_date>2024-02-01</start_date><end_date>2027-04-30</end_date></transaction>'
      + '</contract_transactions></result_records></response>';
    const got = checkbookRows(xml);
    expect('rows' in got && got.rows).toEqual([{ id: 'CT1-1', description: 'JANITORIAL SERVICES', vendor: 'CLEAN CO & SONS INC', start: '2024-02-01', end: '2027-04-30' }]);
    expect(checkbookRows('<html>nope</html>')).toEqual({ error: 'response was not Checkbook XML' });
    expect(checkbookRows('<response><status><result>failure</result><description>bad criteria</description></status></response>')).toMatchObject({ error: expect.stringContaining('bad criteria') });
  });
});

// ---- Fairfax upload ------------------------------------------------------------------------------------------------------------------

const HEADER = 'Date,Record Number,Record Type,Description,Project Name,Address,Status,Applicant,Owner Name,Contractor';
const CSV = [
  HEADER,
  '11/26/2026,BLDR-2026-0001,Residential Mechanical,Replace furnace and AC,,"4512 ELM ST, ANNANDALE VA 22003",Issued,Zyxwvut Personname,Zyxwvut Personname,COOL AIR LLC',
  '11/26/2026,BLDR-2026-0001,Residential Mechanical,Replace furnace and AC,,"4512 ELM ST, ANNANDALE VA 22003",Issued,,,COOL AIR LLC',
  '11/27/2026,LDS-2026-0002,Land Disturbance,Driveway and fence,,"7801 OAK RD, VIENNA VA 22180",Issued,,,',
  '11/27/2026,ZON-2026-0003,Zoning Permit,Home occupation,,"10 PINE CT, RESTON VA 20190",Issued,,,',
  ',BLDR-2026-0004,Residential Building,Roof replacement,,"5 BIRCH LN, BURKE VA 22015",Issued,,,',
].join('\n');

describe('Fairfax weekly CSV upload', () => {
  it('maps the export header and never maps an applicant, owner or contact column', () => {
    const m = mapFairfaxHeader(HEADER.split(','));
    expect(m.missing).toEqual([]);
    expect(m.cols.permit_number).toBe(1);
    expect(m.cols.description).toBe(3);
    expect(Object.values(m.cols)).not.toContain(7);
    expect(Object.values(m.cols)).not.toContain(8);
    expect(mapFairfaxHeader(['Owner Name', 'Applicant']).missing).toEqual(['permit_number', 'date', 'address']);
  });

  it('parses into permit records: exact address for building permits, block for others, one per permit number', () => {
    const r = parseFairfaxCsv(CSV);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toBe(5);
    expect(r.duplicates).toBe(1);
    expect(r.unreadable).toBe(1);
    expect(r.items.map((i) => i.externalId).sort()).toEqual(['BLDR-2026-0001', 'LDS-2026-0002']);
    const b = r.items.find((i) => i.externalId === 'BLDR-2026-0001')!;
    expect(b.source).toBe(FAIRFAX_SOURCE);
    expect(b.categories).toContain('hvac');
    expect(b.summary ?? '').toContain('4512 ELM ST');
    expect(b.contacts?.some((c) => c.role === 'contractor' && /COOL AIR/.test(JSON.stringify(c)))).toBe(true);
    const o = r.items.find((i) => i.externalId === 'LDS-2026-0002')!;
    expect(JSON.stringify(o)).not.toContain('7801');
    expect(JSON.stringify(r.items)).not.toContain('Personname');
    expect(isFairfaxBuilding('Residential Building')).toBe(true);
    expect(isFairfaxBuilding('Zoning Permit')).toBe(false);
  });

  it('refuses an unexpected file with a clear reason', () => {
    expect(parseFairfaxCsv('')).toEqual({ ok: false, error: 'empty' });
    expect(parseFairfaxCsv('a'.repeat(900_001))).toEqual({ ok: false, error: 'too_big' });
    expect(parseFairfaxCsv('just one line')).toEqual({ ok: false, error: 'not_csv' });
    const bad = parseFairfaxCsv('Name,Phone,Email\nx,y,z');
    expect(bad).toMatchObject({ ok: false, error: 'missing_columns' });
    expect(!bad.ok && bad.missing?.join(' ')).toContain('Record Number');
  });

  it('checks, saves only for the owner with the switch on, and the scan reads the upload back', async () => {
    const db = new FakeDb({ holler_source_samples: [] });
    const deps = { gate: async () => ({ ok: true }), db: () => asDb(db), now: () => NOW, switchOn: () => true };
    expect(await runFairfaxUpload({ ...deps, switchOn: () => false }, CSV, 'save')).toEqual({ ok: false, error: 'not_found' });
    expect(await runFairfaxUpload({ ...deps, gate: async () => ({ ok: false }) }, CSV, 'save')).toEqual({ ok: false, error: 'not_found' });
    const check = await runFairfaxUpload(deps, CSV, 'check');
    expect(check).toMatchObject({ ok: true, saved: null, kept: 2 });
    expect(db.tables.holler_source_samples).toHaveLength(0);
    const save = await runFairfaxUpload(deps, CSV, 'save');
    expect(save).toMatchObject({ ok: true, saved: 2 });
    expect(db.tables.holler_source_samples.map((r) => r.source)).toEqual([FAIRFAX_SOURCE, FAIRFAX_SOURCE]);
    const { c, logs } = ctx((async () => { throw new Error('no network'); }) as unknown as typeof fetch, { db: asDb(db) });
    const back = await buildFairfaxUploadAdapter().fetch(c);
    expect(back.map((i) => i.externalId).sort()).toEqual(['BLDR-2026-0001', 'LDS-2026-0002']);
    expect(logs.filter((l) => l.startsWith('error'))).toEqual([]);
  });
});

// ---- Copy ---------------------------------------------------------------------------------------------------------------------------

describe('round 48 copy: EN and ES twins, no em-dash, no banned words', () => {
  const KEYS = Object.keys(en).filter((k) => /^(?:srcl\.type\.(?:facades|boilers|elevators|stop_work|contracts_ending)|srcl\.fixed\.(?:contracts-nyc-ending|upload-fairfax-permits)|title\.contract_ending|tfix\.(?:insp_unsafe|insp_repairs|insp_defects|sla_pending|stop_work|unsafe_building)|title\.insp_(?:facade|boiler|elevator)|approx\.contract|sum\.contract_|brief\.(?:why|known|unknown|next)\.contract-ending|email\.what\.contract_ending)/.test(k));
  it('every new key has both languages, and none says a banned word', () => {
    expect(KEYS.length).toBe(26);
    for (const k of KEYS) {
      const e = (en as Record<string, string>)[k];
      const s = (es as Record<string, string>)[k];
      expect(s, k).toBeTruthy();
      for (const v of [e, s]) {
        expect(v, k).not.toMatch(/—/);
        expect(v, k).not.toMatch(/\bleads?\b|guarantee|you will win|they need you|knock doors|canvass/i);
      }
    }
  });
});
