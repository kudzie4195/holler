/**
 * Round 46: feed health fixes from the 2026-12-04 health email. Every column name below is quoted from that email's error lines (the
 * portals' own column lists, read by the scan). Every source touched is on probation unless a test says it is live.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { SOCRATA_DATASETS, type SocrataDataset } from '@/lib/signals/adapters/socrata-datasets';
import { ARCGIS_DATASETS } from '@/lib/signals/adapters/arcgis-datasets';
import { buildSocrataAdapter, buildSocrataQuery, newestSocrataRecord, parseSocrata, socrataSelectColumns } from '@/lib/signals/adapters/socrata';
import { buildArcgisQuery, parseArcgis } from '@/lib/signals/adapters/arcgis';
import { COVERAGE_VALUE_FIELDS } from '@/lib/signals/adapters/coverage-datasets';
import { TABC_APPLICANT_COLUMNS, TABC_NAME_RULE, TX_SALES_ORG_TYPE, tabcKeep, txSalesKeep } from '@/lib/signals/adapters/next-datasets';
import { DALLAS_ISSUED_DAYS, dallasIssuedWhere } from '@/lib/signals/adapters/socrata-datasets';
import { cleanBusinessName } from '@/lib/contacts/trade-name';
import { quietNote } from '@/lib/signals/newest-record';
import { isLiveRunNote, isProbationNote, isRunNote, notePrefixFor, RUN_NOTE_PREFIX } from '@/lib/signals/probation-note';
import { KNOWN_QUIET_SOURCES, RETIRED_ENV_KEY, RETIRED_SOURCES, knownQuietReason, retiredFeedsEnabled, retiredReason } from '@/lib/signals/retired-sources';
import { missingEnvFor } from '@/lib/signals/run';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { PROBATION_SOURCE_IDS } from '@/lib/signals/probation';
import { planHealth, renderHealthEmail, type HealthAdapter, type HealthRun } from '@/lib/email/health';
import { logLine } from '@/lib/signals/adapters/bids-local';
import { localSourceById } from '@/lib/firecrawl/local-sources';
import { runLocalBidSource, type PipelineReport } from '@/lib/firecrawl/pipeline';
import { resetRobotsCache } from '@/lib/firecrawl/robots';
import { ENV_KEYS } from '@/lib/env';
import { NOW_LIVE } from '../firecrawl/helpers';
import type { AdapterContext } from '@/lib/signals/types';

const NOW = new Date('2026-12-04T15:00:00Z');
const sd = (id: string) => SOCRATA_DATASETS.find((d) => d.id === id)!;
const ad = (id: string) => ARCGIS_DATASETS.find((d) => d.id === id)!;
const PERSON = /Zelda|Quixmore|Marisol|Vantreek/i;

beforeAll(() => vi.stubEnv('HOLLER_BUILDING_REF_SECRET', 'test-only-secret'));
afterAll(() => vi.unstubAllEnvs());
afterEach(() => resetRobotsCache());

// The columns each portal said it has (2026-12-04 email), exactly as quoted.
const TX_SALES_HAS = ['taxpayer_address', 'taxpayer_city', 'taxpayer_county_code', 'taxpayer_name', 'taxpayer_number', 'taxpayer_organization_type', 'taxpayer_state', 'taxpayer_zip_code', 'outlet_address', 'outlet_city', 'outlet_county_code', 'outlet_first_sales_date', 'outlet_inside_outside_city_limits_indicator', 'outlet_naics_code', 'outlet_name', 'outlet_number', 'outlet_permit_issue_date', 'outlet_state', 'outlet_zip_code'];
const TABC_HAS = ['application_submission_date', 'license_type', 'submission_date', 'address', 'address_2', 'application_id', 'applicationstatus', 'city', 'country', 'county', 'gun_sign', 'master_file_id', 'owner', 'phone', 'primary_license_id', 'proposed_city', 'proposed_county', 'proposed_loc_line_1', 'proposed_loc_line_2', 'proposed_state', 'proposed_zip', 'state', 'subordinate_license_id', 'trade_name', 'wine_percent', 'zip'];
const LA_CO_HAS_QUOTED = ['address_end', 'address_fraction_end', 'address_fraction_start', 'address_start', 'applicant_address_1', 'applicant_address_2', 'applicant_address_3', 'applicant_business_name', 'applicant_first_name', 'applicant_last_name', 'contractor_address', 'contractor_city', 'contractor_state', 'contractors_business_name', 'latitude_longitude', 'principal_first_name', 'principal_last_name', 'principal_middle_name', 'street_name', 'assessor_book', 'assessor_page', 'assessor_parcel', 'block', 'census_tract', 'cofo_issue_date', 'cofo_number', 'event_code', 'floor_area_l_a_building_code_definition', 'floor_area_l_a_zoning_code_definition', 'initiating_office', 'issue_date', 'latest_status', 'license', 'license_expiration_date', 'license_type', 'lot', 'occupancy', 'of_residential_dwelling_units', 'of_stories', 'pcis_permit', 'permit_category', 'permit_sub_type', 'permit_type'];
const MIAMI_PERMITS_HAS_QUOTED = ['ApplicationDate', 'ApplicationTypeCode', 'ApplicationTypeDescription', 'ArchitectName', 'Category1', 'Category10', 'Category2', 'Category3', 'Category4', 'Category5', 'Category6', 'Category7', 'Category8', 'Category9', 'CategoryDescription1', 'CategoryDescription10', 'CategoryDescription2', 'CategoryDescription3', 'CategoryDescription4', 'CategoryDescription5', 'CategoryDescription6', 'CategoryDescription7', 'CategoryDescription8', 'CategoryDescription9', 'City', 'CoCcDate', 'ContractorAddress', 'ContractorCity', 'ContractorName', 'ContractorNumber', 'ContractorPhone', 'ContractorState', 'ContractorZip', 'DetailDescriptionComments', 'EstimatedValue', 'Filler', 'FolioNumber', 'GlobalID', 'LastApprovedInspDate', 'LastInspectionDate', 'LegalDescription1', 'LegalDescription2', 'MasterPermitNumber', 'ObjectId', 'OwnerName', 'PermitIssuedDate', 'PermitNumber', 'PermitTotalFee'];
const TEMPE_HAS = ['COIssuedDate', 'COIssuedDateDtm', 'IssuedDate', 'IssuedDateDtm', 'AppliedDate', 'AppliedDateDtm', 'CompletedDate', 'CompletedDateDtm', 'ContractorAddress1', 'ContractorAddress2', 'ContractorCity', 'ContractorCompanyName', 'ContractorEmail', 'ContractorLicNum', 'ContractorPhone', 'ContractorState', 'ContractorZip', 'Description', 'EstProjectCost', 'ExpiresDate', 'ExpiresDateDtm', 'Fee', 'HousingUnits', 'Latitude', 'Longitude', 'OBJECTID', 'OriginalAddress1', 'OriginalAddress2', 'OriginalCity', 'OriginalState', 'OriginalZip', 'PermitClass', 'PermitNum', 'PermitType', 'PermitTypeDesc', 'ProjectName', 'StatusCurrent', 'StatusDate', 'StatusDateDtm', 'TotalSqFt', 'Type', 'VoidDate', 'VoidDateDtm', 'Zone'];

describe('schema drift: the requested columns are in the portal lists the email quotes', () => {
  it('Texas sales tax: taxpayer_organization_type (renamed); every requested column exists; taxpayer name and address never requested', () => {
    expect(TX_SALES_ORG_TYPE).toBe('taxpayer_organization_type');
    for (const id of ['socrata-txsales-dallas-business', 'socrata-txsales-houston-business']) {
      const sel = socrataSelectColumns(sd(id));
      for (const c of sel) expect(TX_SALES_HAS, `${id} asks for ${c}`).toContain(c);
      expect(sel).toContain('taxpayer_organization_type');
      expect(sel).not.toContain('taxpayer_organizational_type');
      expect(sel).not.toContain('taxpayer_name');
      expect(sel).not.toContain('taxpayer_address');
      expect(sd(id).probation).toBe(true);
    }
    const get = (o: Record<string, string>) => (f: string) => o[f] ?? '';
    expect(txSalesKeep(get({ taxpayer_organization_type: 'Texas Limited Liability Company', outlet_naics_code: '722511' }))).toBe(true);
    expect(txSalesKeep(get({ taxpayer_organizational_type: 'Texas Limited Liability Company', outlet_naics_code: '722511' }))).toBe(false); // the old name reads nothing: fail closed
  });

  it('TABC: date submission_date, keep rule on trade_name; owner, ownership_type and received_date never requested; every requested column exists', () => {
    for (const id of ['socrata-tabc-dallas-business', 'socrata-tabc-houston-business']) {
      const d = sd(id);
      const sel = socrataSelectColumns(d);
      for (const c of sel) expect(TABC_HAS, `${id} asks for ${c}`).toContain(c);
      expect(d.dateField).toBe('submission_date');
      for (const c of TABC_APPLICANT_COLUMNS) expect(sel, `${id} asks for ${c}`).not.toContain(c);
      expect(sel).not.toContain('ownership_type');
      expect(sel).not.toContain('received_date');
      expect(sel).not.toContain('address_2');
      expect(sel).not.toContain('proposed_loc_line_2');
      expect(d.zipField).toBe('proposed_zip');
      const where = buildSocrataQuery(d, NOW).get('$where')!;
      expect(where).toMatch(/^submission_date > '/);
      expect(where).toMatch(/upper\(proposed_county\) in \(/);
      expect(where).not.toMatch(/(?<![A-Za-z_])(?:county|city|zip|address|owner|phone)(?![A-Za-z_0-9])/);
      expect(d.probation).toBe(true);
    }
    expect(tabcKeep((f) => (f === 'trade_name' ? 'LONE STAR CANTINA LLC' : ''))).toBe(true);
    for (const name of ['', 'Zelda Quixmore', 'QUIXMORE, ZELDA']) expect(tabcKeep((f) => (f === 'trade_name' ? name : '')), name).toBe(false);
  });

  it('TABC through the parser: a person trade name drops the row before anything is built; the owner is never stored', () => {
    const t = sd('socrata-tabc-dallas-business');
    const r = (o: Record<string, string>) => ({ application_id: 'A1', submission_date: '2026-11-30T00:00:00.000', license_type: 'Mixed Beverage Permit', trade_name: 'LONE STAR CANTINA LLC', proposed_loc_line_1: '400 ELM ST', proposed_city: 'DALLAS', proposed_zip: '75201', proposed_county: 'DALLAS', owner: 'Zelda Quixmore', ...o });
    const items = parseSocrata([r({}), r({ application_id: 'A2', trade_name: 'Zelda Quixmore' })], t);
    expect(items.map((s) => s.externalId)).toEqual(['A1']);
    expect(items[0].occurredAt.slice(0, 10)).toBe('2026-11-30');
    expect(JSON.stringify(items)).not.toMatch(PERSON);
  });

  it('TABC (review P1-1): a mailing address that differs from the proposed one: only the proposed location is stored, at block level', () => {
    const t = sd('socrata-tabc-dallas-business');
    const row = {
      application_id: 'A7', submission_date: '2026-11-30T00:00:00.000', license_type: 'Mixed Beverage Permit', trade_name: 'LONE STAR CANTINA LLC',
      proposed_loc_line_1: '2418 N HENDERSON AVE', proposed_loc_line_2: 'STE 110', proposed_city: 'DALLAS', proposed_zip: '75206', proposed_county: 'DALLAS',
      address: '9 QUIET HOLLOW LN', address_2: 'APT 4', city: 'PLANO', zip: '75093', county: 'COLLIN', phone: '214-555-0142', owner: 'Zelda Quixmore',
    };
    const [s] = parseSocrata([row], t);
    expect(s.summary).toBe('Mixed Beverage Permit | 2400 block of N HENDERSON AVE');
    const site = s.contacts?.find((c) => c.role === 'site');
    expect(site?.address).toBe('2400 block of N HENDERSON AVE');
    expect(site?.zip).toBe('75206');
    expect(site?.city).toBe('DALLAS');
    const all = JSON.stringify(s);
    for (const v of ['2418', 'STE 110', 'QUIET HOLLOW', 'APT 4', 'PLANO', '75093', 'COLLIN', '214-555-0142', 'Zelda', 'Quixmore']) expect(all, v).not.toContain(v);
  });

  it('TABC (review P1-1): the request never names a mailing column, in $select or $where', async () => {
    for (const id of ['socrata-tabc-dallas-business', 'socrata-tabc-houston-business']) {
      const urls: string[] = [];
      const c: AdapterContext = { since: NOW, now: NOW, env: {}, log: () => undefined, fetch: (async (u: unknown) => (urls.push(String(u)), Response.json([]))) as typeof fetch };
      await buildSocrataAdapter(sd(id)).fetch(c);
      const q = new URL(urls[0]).searchParams;
      const sel = q.get('$select')!.split(',');
      for (const col of TABC_APPLICANT_COLUMNS) expect(sel, `${id} $select names ${col}`).not.toContain(col);
      const where = q.get('$where')!;
      for (const col of TABC_APPLICANT_COLUMNS) expect(new RegExp(`(?<![A-Za-z_])${col}(?![A-Za-z_0-9])`).test(where), `${id} $where names ${col}`).toBe(false);
      expect(where).toContain('upper(proposed_county)');
    }
  });

  it('TABC (review P2-4): the keep rule and the stored-name rule are the same rule', () => {
    expect(TABC_NAME_RULE.storefront).toBe(true);
    const t = sd('socrata-tabc-dallas-business');
    for (const name of ['LONE STAR CANTINA LLC', 'Okonkwo Lounge LLC', 'Garcia Restaurant LLC', "Joe's Bar & Grill", 'TACO BELL', 'Zelda Quixmore', 'BAYOU GRILL']) {
      const kept = tabcKeep((f) => (f === 'trade_name' ? name : ''));
      expect(kept, name).toBe(cleanBusinessName(name, TABC_NAME_RULE) !== null);
      const items = parseSocrata([{ application_id: 'N1', submission_date: '2026-11-30T00:00:00.000', license_type: 'Mixed Beverage Permit', trade_name: name, proposed_loc_line_1: '400 ELM ST', proposed_city: 'DALLAS', proposed_zip: '75201' }], t);
      expect(items.length, name).toBe(kept ? 1 : 0);
      if (kept) expect(items[0].contacts?.some((c) => c.role === 'business' && c.name), `${name}: kept, so its name is stored`).toBe(true);
    }
  });

  it('TABC (review P2-2): a quiet run whose newest value is not a date says "date column type unconfirmed"', async () => {
    const t = sd('socrata-tabc-dallas-business');
    expect(t.dateTypeUnconfirmed).toBe(true);
    for (const newest of [[{ submission_date: '11/30/2026' }], 'down'] as const) {
      const logs: string[] = [];
      const f = (async (u: unknown) => {
        const q = new URL(String(u)).searchParams;
        if (q.get('$limit') === '1') return newest === 'down' ? new Response('x', { status: 500 }) : Response.json(newest);
        return Response.json([]);
      }) as typeof fetch;
      await buildSocrataAdapter(t).fetch({ since: NOW, now: NOW, env: {}, log: (m) => logs.push(m), fetch: f });
      expect(logs, JSON.stringify(newest)).toEqual(['probation note: socrata-tabc-dallas-business: no rows in the last 14 days; date column type unconfirmed (submission_date may be text, so the date window matches nothing)']);
      expect(logs.join(' ')).not.toMatch(/could not be read|11\/30/);
    }
    // A real date keeps the usual note.
    const logs: string[] = [];
    const f = (async (u: unknown) => Response.json(new URL(String(u)).searchParams.get('$limit') === '1' ? [{ submission_date: '2026-11-30T00:00:00.000' }] : [])) as typeof fetch;
    await buildSocrataAdapter(t).fetch({ since: NOW, now: NOW, env: {}, log: (m) => logs.push(m), fetch: f });
    expect(logs).toEqual(['probation note: socrata-tabc-dallas-business: no rows in the last 14 days; the newest record in the dataset is 2026-11-30']);
  });

  it('Texas sales tax (review P2-5): the outlet address is stored and printed at block level only', () => {
    const tx = sd('socrata-txsales-dallas-business');
    const [s] = parseSocrata([{ taxpayer_number: '32012345678', outlet_number: '00001', outlet_permit_issue_date: '2026-11-30T00:00:00.000', outlet_naics_code: '722511', taxpayer_organization_type: 'CL', outlet_name: 'DESERT GRILL LLC', outlet_address: '1840 ELM ST', outlet_city: 'DALLAS', outlet_zip_code: '75201' }], tx);
    expect(s.summary).toBe('Food service and lodging | 1800 block of ELM ST');
    expect(s.contacts?.find((c) => c.role === 'site')?.address).toBe('1800 block of ELM ST');
    expect(JSON.stringify(s)).not.toContain('1840');
    const [u] = parseSocrata([{ taxpayer_number: '32012345678', outlet_number: '00002', outlet_permit_issue_date: '2026-11-30T00:00:00.000', outlet_naics_code: '722511', taxpayer_organization_type: 'CL', outlet_name: 'DESERT GRILL LLC', outlet_address: '1840 ELM ST STE 4', outlet_city: 'DALLAS', outlet_zip_code: '75201' }], tx);
    expect(u.summary).toBe('Food service and lodging');
    expect(u.contacts?.some((c) => c.role === 'site')).toBeFalsy();
  });

  it('LA certificates of occupancy: address_start + street_name, latitude_longitude, contractors_business_name; no applicant or principal column', () => {
    const la = sd('socrata-la-occupancy-permits');
    const sel = socrataSelectColumns(la);
    for (const c of ['cofo_number', 'cofo_issue_date', 'address_start', 'street_name', 'latitude_longitude', 'contractors_business_name', 'permit_type', 'permit_sub_type']) {
      expect(sel).toContain(c);
      expect(LA_CO_HAS_QUOTED).toContain(c);
    }
    for (const c of ['address', 'latitude', 'longitude', 'contractor_business_name']) expect(sel, c).not.toContain(c);
    expect(sel.join(',')).not.toMatch(/applicant_|principal_/);
    expect(la.probation).toBe(true);
  });

  it('LA: the point is read from latitude_longitude as an object or as text, and the address is house number plus street', () => {
    const la = sd('socrata-la-occupancy-permits');
    const base = { cofo_number: 'CO-9', cofo_issue_date: '2026-11-30T00:00:00.000', permit_type: 'Bldg-New', permit_sub_type: 'Apartment', address_start: '800', street_name: 'S FIGUEROA ST', zip_code: '90017', contractors_business_name: 'PACIFIC BUILDERS INC', applicant_first_name: 'Zelda', principal_last_name: 'Quixmore' };
    for (const point of [{ latitude: '34.0485', longitude: '-118.2606' }, { type: 'Point', coordinates: [-118.2606, 34.0485] }, '(34.0485, -118.2606)']) {
      const [s] = parseSocrata([{ ...base, latitude_longitude: point }], la);
      expect(s.lat, JSON.stringify(point)).toBeCloseTo(34.0485, 3);
      expect(s.lon).toBeCloseTo(-118.2606, 3);
      expect(s.summary).toMatch(/800 S FIGUEROA ST/);
      expect(s.contacts?.find((c) => c.role === 'contractor')?.name).toBe('PACIFIC BUILDERS INC');
      expect(JSON.stringify(s)).not.toMatch(PERSON);
    }
  });

  it('Miami-Dade permits: PermitNumber and PermitIssuedDate; OwnerName, ArchitectName, ContractorNumber, FolioNumber and the legal description never asked for', () => {
    const d = ad('arcgis-miamidade-permits');
    expect(d.idField).toBe('PermitNumber');
    expect(d.dateField).toBe('PermitIssuedDate');
    expect(d.statusField).toBeUndefined();
    const present = new Set([...MIAMI_PERMITS_HAS_QUOTED, 'PropertyAddress']);
    const out = buildArcgisQuery(d, NOW, present).get('outFields')!.split(',');
    for (const c of ['PermitNumber', 'PermitIssuedDate', 'ContractorName', 'EstimatedValue', 'CategoryDescription1']) expect(out).toContain(c);
    for (const c of ['OwnerName', 'ArchitectName', 'ContractorNumber', 'ContractorPhone', 'ContractorAddress', 'FolioNumber', 'LegalDescription1', 'LegalDescription2']) expect(out, c).not.toContain(c);
    expect(COVERAGE_VALUE_FIELDS['arcgis-miamidade-permits'].fields).toEqual(['EstimatedValue']);
    const [s] = parseArcgis({ features: [{ attributes: { PermitNumber: 'BP1', PermitIssuedDate: Date.parse('2026-11-30T15:00:00Z'), ApplicationTypeDescription: 'REPAIR', CategoryDescription1: 'REROOF', PropertyAddress: '1450 NW 7 ST', ContractorName: 'SUNSHINE ROOFING INC', OwnerName: 'Zelda Quixmore', DetailDescriptionComments: 'REROOF FOR MARISOL VANTREEK' }, geometry: { x: -80.21, y: 25.78 } }] }, d);
    expect(s.externalId).toBe('BP1');
    expect(JSON.stringify(s)).not.toMatch(PERSON);
    expect(d.probation).toBe(true);
  });

  it('Tempe: IssuedDateDtm is the date (IssuedDate is text); every configured column but WorkClass is in the layer', () => {
    const d = ad('arcgis-tempe-permits');
    expect(d.dateField).toBe('IssuedDateDtm');
    for (const c of [d.idField, d.dateField, ...d.titleFields, ...d.textFields, ...d.summaryFields, ...(d.addressFields ?? []), d.zipField, d.latField, d.lonField, d.statusField].filter(Boolean) as string[]) {
      if (c !== 'WorkClass') expect(TEMPE_HAS, c).toContain(c);
    }
    expect(buildArcgisQuery(d, NOW, new Set(TEMPE_HAS)).get('outFields')).not.toMatch(/ContractorEmail|ContractorPhone|ContractorLicNum/);
    expect(d.probation).toBe(true);
  });
});

describe('socrata-dallas-permits: newest first by design (the dataset is not frozen)', () => {
  it('the issue-day filter: every spelling of each of the last 14 Dallas days, exact match only', () => {
    expect(DALLAS_ISSUED_DAYS).toBe(14);
    const w = dallasIssuedWhere(new Date('2027-01-05T15:00:00Z'));
    const days = [...w.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    for (const v of ['01/05/27', '1/5/27', '01/05/2027', '1/5/2027', '12/31/26', '12/23/26', '12/23/2026']) expect(days, v).toContain(v);
    expect(days).not.toContain('12/22/26'); // 14 days: Jan 5 back to Dec 23
    expect(w.startsWith('issued_date in (')).toBe(true);
    expect(w).not.toMatch(/issued_date\s*[<>]/);
    // The Dallas calendar day, not UTC: 05:00 UTC on Jan 6 is still Jan 5 in Dallas.
    expect(dallasIssuedWhere(new Date('2027-01-06T05:00:00Z'))).toContain("'01/05/27'");
    expect(dallasIssuedWhere(new Date('2027-01-06T05:00:00Z'))).not.toContain("'01/06/27'");
  });
  it('the order is issue day then permit number, both descending, whatever order the portal keeps; six pages, stable', async () => {
    const d = sd('socrata-dallas-permits');
    expect(d.maxPages).toBe(6);
    const q = buildSocrataQuery(d, NOW);
    expect(q.get('$order')).toBe('issued_date DESC, permit_number DESC');
    expect(q.get('$where')).toContain(' AND (issued_date in (');
    // A portal that honours $order on a shuffled table: the first page is the newest day, highest permit number first.
    const days = ['12/04/26', '12/03/26', '12/01/26', '11/25/26', '11/21/26'];
    const table = days.flatMap((day, i) => Array.from({ length: 150 }, (_, k) => ({ permit_number: `RES-MEC-26-${String(i * 1000 + k).padStart(6, '0')}`, issued_date: day, permit_type: 'Residential Alteration Permit', work_description: 'Re-roof', land_use: 'SINGLE FAMILY', street_address: '1500 MARILLA ST', zip_code: '75201', value: '$12,000' })));
    table.sort(() => 0.5 - Math.random());
    const urls: string[] = [];
    const portal = (async (u: unknown) => {
      urls.push(String(u));
      const p = new URL(String(u)).searchParams;
      const allowed = new Set([...p.get('$where')!.matchAll(/'([^']+\/[^']+)'/g)].map((m) => m[1]));
      const [k1, k2] = p.get('$order')!.split(',').map((x) => x.trim().split(' ')[0]);
      const rows = table.filter((r) => allowed.has(r.issued_date)).sort((a, b) => (a[k1 as 'issued_date'] < b[k1 as 'issued_date'] ? 1 : a[k1 as 'issued_date'] > b[k1 as 'issued_date'] ? -1 : a[k2 as 'permit_number'] < b[k2 as 'permit_number'] ? 1 : -1));
      const off = Number(p.get('$offset') ?? 0);
      return Response.json(rows.slice(off, off + Number(p.get('$limit'))));
    }) as typeof fetch;
    const now = new Date('2026-12-04T18:00:00Z');
    const items = await buildSocrataAdapter(d).fetch({ since: now, now, env: {}, log: () => undefined, fetch: portal });
    expect(urls.length).toBe(2); // 750 rows: 500 + 250
    expect(items).toHaveLength(750);
    expect(items[0].occurredAt.slice(0, 10)).toBe('2026-12-04');
    expect(items[0].externalId).toBe('RES-MEC-26-000149');
    const dates = items.map((s) => s.occurredAt);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(new Set(items.map((s) => s.externalId)).size).toBe(750); // no row read twice
    expect(d.probation).toBe(true);
  });
});

describe('socrata-nyc-hpd-violations: the newest-record read is bounded', () => {
  const hpd = sd('socrata-nyc-hpd-violations');
  it('looks at the last 30 days only, newest first, one row', async () => {
    expect(hpd.newestProbeDays).toBe(30);
    const urls: string[] = [];
    const f = (async (u: unknown) => (urls.push(String(u)), Response.json([{ novissueddate: '2026-12-02T00:00:00.000' }]))) as typeof fetch;
    expect(await newestSocrataRecord(hpd, f, {}, NOW)).toBe('2026-12-02T00:00:00.000');
    const q = new URL(urls[0]).searchParams;
    expect(q.get('$where')).toBe("novissueddate > '2026-11-04T10:00:00'");
    expect(q.get('$order')).toBe('novissueddate DESC');
    expect(q.get('$limit')).toBe('1');
  });
  it('a dataset without newestProbeDays reads the whole dataset as before', async () => {
    const urls: string[] = [];
    const f = (async (u: unknown) => (urls.push(String(u)), Response.json([]))) as typeof fetch;
    expect(await newestSocrataRecord(sd('socrata-nyc-rodent-violations'), f, {}, NOW)).toBe('none');
    expect(new URL(urls[0]).searchParams.get('$where')).toBeNull();
  });
  it('the quiet run says the newest day, or how far an empty bounded read looked', async () => {
    expect(quietNote(hpd.id, 2, 'dataset', '2026-12-02T00:00:00.000', 30)).toBe('probation note: socrata-nyc-hpd-violations: no rows in the last 2 days; the newest record in the dataset is 2026-12-02');
    expect(quietNote(hpd.id, 2, 'dataset', 'none', 30)).toBe('probation note: socrata-nyc-hpd-violations: no rows in the last 2 days; the dataset holds no record in the last 30 days');
    expect(quietNote(hpd.id, 2, 'dataset', 'none')).toMatch(/the dataset holds no record$/);
    const logs: string[] = [];
    const f = (async (u: unknown) => {
      const q = new URL(String(u)).searchParams;
      return Response.json(q.get('$limit') === '1' ? [{ novissueddate: '2026-12-02T00:00:00.000' }] : []);
    }) as typeof fetch;
    await buildSocrataAdapter(hpd).fetch({ since: NOW, now: NOW, env: {}, log: (m) => logs.push(m), fetch: f });
    expect(logs).toEqual(['probation note: socrata-nyc-hpd-violations: no rows in the last 2 days; the newest record in the dataset is 2026-12-02']);
  });
});

describe('a live source run note is not labelled "probation note"', () => {
  it('prefix by probation flag; every reader treats "run note:" as a note', () => {
    expect(notePrefixFor(true)).toBe('probation note:');
    expect(notePrefixFor(false)).toBe(RUN_NOTE_PREFIX);
    const live = 'run note: row cap reached: 1000 rows read (limit 1000); older rows in the window were not read';
    expect(isLiveRunNote(live)).toBe(true);
    expect(isProbationNote(live)).toBe(false);
    expect(isRunNote(live)).toBe(true);
  });
  it('the health email reads a live run note as a Watch line, never an error', () => {
    const adapters: HealthAdapter[] = [{ id: 'socrata-nyc-hpd-heat', label: 'x', kind: 'civic', cadenceMinutes: 360 }];
    const runs: HealthRun[] = [{ source: 'socrata-nyc-hpd-heat', started_at: '2026-12-04T14:50:00Z', fetched: 1000, inserted: 40, error: 'run note: row cap reached: 1000 rows read (limit 1000); older rows in the window were not read' }];
    const r = planHealth({ adapters, runs, counts: { newSignupsLast24h: 0 } as never, now: NOW });
    expect(r.problems).toEqual([]);
    expect(r.watch).toEqual(['socrata-nyc-hpd-heat: run note: row cap reached: 1000 rows read (limit 1000); older rows in the window were not read']);
  });
});

describe('HOLLER_RETIRED_FEEDS_ENABLED: retired feeds and recorded quiet reasons', () => {
  const RETIRED = ['arcgis-houston-311', 'arcgis-phoenix-permits', 'arcgis-phoenix-violations', 'arcgis-phoenix-liquor-business', 'carto-phl-sales'];
  it('the switch is off unless 1, true, on or yes, and it is registered', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'nope']) expect(retiredFeedsEnabled(v), String(v)).toBe(false);
    for (const v of ['1', 'true', 'ON', ' yes ']) expect(retiredFeedsEnabled(v), v).toBe(true);
    expect(ENV_KEYS).toContain('HOLLER_RETIRED_FEEDS_ENABLED');
    expect(readFileSync('.env.example', 'utf8')).toMatch(/^HOLLER_RETIRED_FEEDS_ENABLED=$/m);
    expect(readFileSync('LAUNCH.md', 'utf8')).toContain('`HOLLER_RETIRED_FEEDS_ENABLED`');
  });
  it('exactly these five are retired; each is a registered PROBATION source with a reason, a date and a way back', () => {
    expect(Object.keys(RETIRED_SOURCES).sort()).toEqual([...RETIRED].sort());
    for (const id of RETIRED) {
      const a = ALL_ADAPTERS.find((x) => x.id === id);
      expect(a, id).toBeDefined();
      expect(a!.probation, id).toBe(true);
      expect(PROBATION_SOURCE_IDS.has(id), id).toBe(true);
      expect(RETIRED_SOURCES[id].checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(RETIRED_SOURCES[id].reason.length).toBeGreaterThan(20);
      expect(RETIRED_SOURCES[id].revive.length).toBeGreaterThan(10);
    }
    for (const id of Object.keys(KNOWN_QUIET_SOURCES)) expect(ALL_ADAPTERS.some((x) => x.id === id && x.probation), id).toBe(true);
    const text = JSON.stringify([RETIRED_SOURCES, KNOWN_QUIET_SOURCES]);
    expect(text).not.toMatch(/\u2014/);
  });
  it('off: the scan list is exactly what it was (no source gains a missing key)', () => {
    vi.stubEnv('HOLLER_RETIRED_FEEDS_ENABLED', '');
    for (const a of ALL_ADAPTERS) expect(missingEnvFor(a, {}), a.id).not.toContain(RETIRED_ENV_KEY);
    for (const id of RETIRED) expect(retiredReason(id, false)).toBeNull();
    expect(knownQuietReason('socrata-montgomery-violations', false)).toBeNull();
  });
  it('on: only the five are skipped, each naming the retired key', () => {
    const hit = ALL_ADAPTERS.filter((a) => missingEnvFor(a, { HOLLER_RETIRED_FEEDS_ENABLED: '1' }).includes(RETIRED_ENV_KEY)).map((a) => a.id).sort();
    expect(hit).toEqual([...RETIRED].sort());
  });
  it('off, the health email is unchanged: a retired source that errors still pages', () => {
    const adapters: HealthAdapter[] = [{ id: 'arcgis-houston-311', label: 'x', kind: 'civic', cadenceMinutes: 180 }];
    const runs: HealthRun[] = [{ source: 'arcgis-houston-311', started_at: '2026-12-04T14:50:00Z', fetched: 0, inserted: 0, error: "error: arcgis-houston-311: could not read the layer's field list; no query sent this run (why: an ArcGIS error (code 404))" }];
    const r = planHealth({ adapters, runs, counts: {} as never, now: NOW });
    expect(r.problems[0]).toMatch(/^arcgis-houston-311: errored on its latest run/);
    expect(r.notConfigured).toEqual([]);
  });
  it('on, a retired source is listed with its reason and never pages; a known-quiet source says why under Watch', () => {
    const at = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
    const adapters: HealthAdapter[] = [
      { id: 'arcgis-houston-311', label: 'x', kind: 'civic', cadenceMinutes: 180, missingEnv: [RETIRED_ENV_KEY], retired: retiredReason('arcgis-houston-311', true) },
      { id: 'socrata-montgomery-violations', label: 'x', kind: 'civic', cadenceMinutes: 720, knownQuiet: knownQuietReason('socrata-montgomery-violations', true) },
      { id: 'socrata-austin-inspections', label: 'x', kind: 'civic', cadenceMinutes: 720 },
    ];
    const runs: HealthRun[] = [];
    for (const h of [0.2, 12, 24, 36, 48, 60, 72, 84]) {
      runs.push({ source: 'socrata-montgomery-violations', started_at: at(h), fetched: 0, inserted: 0, error: null });
      runs.push({ source: 'socrata-austin-inspections', started_at: at(h), fetched: 0, inserted: 0, error: null });
    }
    const r = planHealth({ adapters, runs, counts: {} as never, now: NOW });
    expect(r.notConfigured).toEqual([`arcgis-houston-311: retired upstream, not fetched (${RETIRED_SOURCES['arcgis-houston-311'].reason})`]);
    expect(r.problems).toEqual(['socrata-austin-inspections: no new rows for 3 days running']);
    expect(r.watch).toEqual([`socrata-montgomery-violations: no new rows for 3 days, a recorded reason: ${KNOWN_QUIET_SOURCES['socrata-montgomery-violations'].reason}`]);
    expect(r.knownQuiet).toEqual({ 'socrata-montgomery-violations': KNOWN_QUIET_SOURCES['socrata-montgomery-violations'].reason });
    const quiet = (id: string) => ({ id, state: 'healthy', reason: 'ok', lastSuccessAt: null, sinceSuccessMs: null, lastRecordAt: null, rowsHistory: 'none', detail: '' });
    const text = renderHealthEmail({ ...r, sourceStates: { counts: { healthy: 2, delayed: 0, degraded: 0, unavailable: 0, not_set_up: 1 }, behind: 0, attention: [], quiet: [quiet('socrata-austin-inspections'), quiet('socrata-montgomery-violations')], total: 3 } as never }).text;
    expect(text).toContain('Running but never returned a row in the history we hold (check the source is still right): socrata-austin-inspections\n');
    expect(text).toContain(`Running but never returned a row, for a recorded reason: socrata-montgomery-violations (${KNOWN_QUIET_SOURCES['socrata-montgomery-violations'].reason})`);
    expect(text).toContain('Not configured (skipped on purpose)\n- arcgis-houston-311: retired upstream, not fetched');
    expect(text).not.toMatch(/\u2014/);
  });
});

describe('bids-dunwoody: an unreachable robots.txt says why (the page is still never fetched)', () => {
  const DW = localSourceById('bids-dunwoody')!;
  it('the reason from robots.ts rides in the error line', async () => {
    const BOTH = { HOLLER_BIDS_ENABLED: '1', HOLLER_LOCAL_BIDS_ENABLED: '1', FIRECRAWL_API_KEY: 'fc-test-key-0000000000' };
    const calls: string[] = [];
    const robots = vi.fn(async (u: unknown) => (calls.push(String(u)), new Response('no', { status: 403 }))) as unknown as typeof fetch;
    const r = await runLocalBidSource(DW, { fetch: robots, env: BOTH, now: NOW_LIVE, log: () => undefined, db: null, makeClient: () => { throw new Error('no Firecrawl call may be made'); } });
    expect(r.reason).toBe('robots_unreachable');
    expect(calls.every((u) => u.endsWith('/robots.txt'))).toBe(true);
    expect(logLine(DW, r)).toBe('error: bids-dunwoody: robots_unreachable (the agency robots.txt could not be read, so the page is not fetched; robots.txt HTTP 403)');
  });
  it('without a reason the line is exactly what it was', () => {
    const rep = { source: DW.id, status: 'skipped', reason: 'robots_unreachable', calls: 0, creditsEstimated: 0, kept: [], rowsExtracted: 0, notes: [] } as unknown as PipelineReport;
    expect(logLine(DW, rep)).toBe('error: bids-dunwoody: robots_unreachable (the agency robots.txt could not be read, so the page is not fetched)');
  });
});

describe('the decisions are written where the next worker looks', () => {
  it('Montgomery: corrected violations stay out, no coverage claim, quiet reason recorded', () => {
    const m = sd('socrata-montgomery-violations');
    expect(m.probation).toBe(true);
    expect(m.extraWhereAt?.(NOW)).toMatch(/^corrected IS NULL OR corrected > '/);
    expect(KNOWN_QUIET_SOURCES[m.id]).toBeDefined();
  });
  it('every dataset this round touched stays on probation (samples only)', () => {
    const ids = ['socrata-txsales-dallas-business', 'socrata-txsales-houston-business', 'socrata-tabc-dallas-business', 'socrata-tabc-houston-business', 'socrata-la-occupancy-permits', 'socrata-dallas-permits', 'socrata-nyc-hpd-violations', 'socrata-montgomery-violations'];
    for (const id of ids) expect((sd(id) as SocrataDataset).probation, id).toBe(true);
    for (const id of ['arcgis-miamidade-permits', 'arcgis-tempe-permits']) expect(ad(id).probation, id).toBe(true);
  });
});
