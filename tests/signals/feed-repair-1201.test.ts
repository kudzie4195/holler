// 2026-12-01 feed repair: three probation Socrata feeds and the live Atlanta ArcGIS layer. Column names below were read from each portal's
// live column list (api/views/<id>.json) and live rows on 2026-12-01; row VALUES are copied from live rows (NYC rodent result vocabulary, NYC
// certificate-of-occupancy text dates and padded street names, Montgomery "0" coordinates and repeated violation ids).
import { describe, expect, it, vi } from 'vitest';
import { SOCRATA_DATASETS, type SocrataDataset } from '@/lib/signals/adapters/socrata-datasets';
import { ARCGIS_DATASETS, type ArcgisDataset } from '@/lib/signals/adapters/arcgis-datasets';
import { buildSocrataQuery, parseSocrataReport, sendsSelect, socrataSelectColumns } from '@/lib/signals/adapters/socrata';
import { buildArcgisQuery } from '@/lib/signals/adapters/arcgis';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-12-01T15:00:00Z');
const soc = (id: string) => SOCRATA_DATASETS.find((d) => d.id === id)! as SocrataDataset;
const parse = (ds: SocrataDataset, rows: unknown[]) => parseSocrataReport(rows, ds, { now: NOW });

/** Live column lists, 2026-12-01 (computed-region columns left out). */
const LIVE = {
  rodent: ['job_id', 'inspection_date', 'inspection_type', 'house_number', 'street_name', 'zip_code', 'borough', 'result', 'letter_type', 'observations', 'bbl', 'boro_code', 'block', 'lot', 'x_coord', 'y_coord', 'latitude', 'longitude', 'location', 'community_board', 'council_district', 'census_tract', 'bin', 'nta'],
  montgomery: ['case_number', 'date_filed', 'date_assigned', 'date_closed', 'disposition', 'street_address', 'unit_number', 'city', 'zip_code', 'service_request_number', 'service_request_created_date', 'service_request_closed_time', 'service_request_status', 'violation_id', 'inspection_date', 'corrected', 'location_description', 'action', 'code_reference', 'condition', 'item', 'latitude', 'longitude', 'geolocation'],
  occupancy: ['job_filing_name', 'job_type', 'bin', 'borough', 'house_no', 'street_name', 'block', 'lot', 'zip_code', 'submitted_date', 'c_of_o_status', 'c_of_o_sequence', 'c_of_o_filing_type', 'community_board', 'c_of_o_issuance_date', 'application_number', 'number_of_dwelling_units', 'c_of_o_number', 'latitude', 'longitude', 'citycouncildistrict', 'bbl', 'censustract2010', 'ntaname'],
};

const RODENT = soc('socrata-nyc-rodent-violations');
const MONT = soc('socrata-montgomery-violations');
const NYCCO = soc('socrata-nyc-occupancy-permits');

describe('every requested column exists on the live portal (the cause of "schema mismatch")', () => {
  it.each([
    ['rodent', RODENT, LIVE.rodent],
    ['montgomery', MONT, LIVE.montgomery],
    ['occupancy', NYCCO, LIVE.occupancy],
  ] as const)('%s: $select is a subset of the live column list', (_n, ds, live) => {
    expect(sendsSelect(ds)).toBe(true);
    for (const c of socrataSelectColumns(ds)) expect(live, `${ds.id}: ${c}`).toContain(c);
    // The query columns too ($where / $order).
    expect(live).toContain(ds.queryDateField ?? ds.dateField);
  });

  it('privacy: unit and free-text location (Montgomery), observations and letters (rodent) are never requested', () => {
    expect(socrataSelectColumns(MONT)).not.toContain('unit_number');
    expect(socrataSelectColumns(MONT)).not.toContain('location_description');
    expect(socrataSelectColumns(RODENT)).not.toContain('observations');
    expect(socrataSelectColumns(RODENT)).not.toContain('letter_type');
  });

  it('the three stay on probation and schema-unverified (fixing is not promoting)', () => {
    for (const ds of [RODENT, MONT, NYCCO]) expect([ds.probation, ds.schemaUnverified], ds.id).toEqual([true, true]);
  });
});

describe('NYC rodent: live result vocabulary', () => {
  const row = (result: string, over: Record<string, unknown> = {}) => ({
    job_id: 'PC6119000', inspection_date: '2026-11-28T10:15:00.000', inspection_type: 'Initial', house_number: '943', street_name: 'COLUMBUS AVENUE',
    zip_code: '10025', result, latitude: '40.799431588257', longitude: '-73.962707475241', ...over,
  });
  // The server filter is upper(result) like '%RAT%'; mirror it on the live values.
  const serverKeeps = (r: string) => r.toUpperCase().includes('RAT');

  it('the filter keeps only the two rat findings among the live values', () => {
    const live = ['Passed', 'Failed for Rat Activity', 'Failed for Other Reason', 'Failed for Rat Activity and Other Reason', 'Bait applied', 'Stoppage done', 'Monitoring visit', 'Cleanup done'];
    expect(live.filter(serverKeeps)).toEqual(['Failed for Rat Activity', 'Failed for Rat Activity and Other Reason']);
    expect(buildSocrataQuery(RODENT, NOW).get('$where')).toContain("upper(result) like '%RAT%'");
  });

  it.each(['Failed for Rat Activity', 'Failed for Rat Activity and Other Reason'])('"%s" is a pest-control violation', (result) => {
    const [item] = parse(RODENT, [row(result)]).items;
    expect(item.categories).toContain('pest-control');
    expect(item.externalId).toBe('PC6119000:2026-11-28T10:15:00.000');
  });

  it('a compliance re-inspection of the same job is its own record', () => {
    const items = parse(RODENT, [row('Failed for Rat Activity'), row('Failed for Rat Activity', { inspection_date: '2026-11-30T09:00:00.000', inspection_type: 'Compliance' })]).items;
    expect(new Set(items.map((i) => i.externalId)).size).toBe(2);
  });
});

describe('Montgomery: live columns and values', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    violation_id: '771640', inspection_date: '2026-11-20T00:00:00.000', item: 'Roach infestation', condition: 'Infestation',
    street_address: '1316 FENWICK LN', zip_code: '20910', latitude: '38.9967', longitude: '-77.0261', ...over,
  });

  it('asks for violations on inspection_date; the uncorrected rule is read in code (round 45: the server filter matched nothing)', () => {
    const w = buildSocrataQuery(MONT, NOW).get('$where')!;
    expect(w).toMatch(/^inspection_date > '/);
    expect(w).not.toContain('corrected IS NULL');
    expect(w).not.toMatch(/date_inspected|date_corrected/);
  });

  it('one violation listed once per service request collapses to one record', () => {
    const items = parse(MONT, [row(), row(), row()]).items;
    expect(items).toHaveLength(1);
    expect(items[0].categories).toContain('pest-control');
  });

  it('latitude/longitude "0" is no location, never a point at 0,0', () => {
    const items = parse(MONT, [row({ latitude: '0', longitude: '0' })]).items;
    expect(items).toHaveLength(1);
    expect([items[0].lat, items[0].lon]).not.toEqual([0, 0]);
  });
});

describe('NYC certificates of occupancy: the timeout', () => {
  it('the window and order use submitted_date (calendar_date), never the TEXT issuance column', () => {
    const q = buildSocrataQuery(NYCCO, NOW);
    expect(q.get('$where')).toMatch(/^submitted_date > '2026-11-17T/);
    expect(q.get('$where')).not.toContain('c_of_o_issuance_date');
    expect(q.get('$order')).toBe('submitted_date DESC');
  });

  it('reads the live text date and padded street; id is the certificate number', () => {
    const r = parse(NYCCO, [{
      c_of_o_number: '1091084-0000008', c_of_o_issuance_date: '11/27/26  9:41:59 AM', c_of_o_status: 'CO Issued', c_of_o_filing_type: 'Renewal Without Change',
      borough: 'Manhattan', house_no: '211', street_name: 'WEST   84 STREET', zip_code: '10024', latitude: '40.786', longitude: '-73.976',
    }]);
    expect(r.items).toHaveLength(1);
    const [n] = r.items;
    expect(n.externalId).toBe('1091084-0000008');
    expect(n.occurredAt.slice(0, 10)).toBe('2026-11-27');
    expect(n.permitStage).toBe('certificate_of_occupancy');
    expect(n.summary ?? '').toMatch(/200 block of WEST 84 STREET/);
  });

  it('a certificate issued more than 30 days ago (submitted lately) is dropped', () => {
    const r = parse(NYCCO, [{ c_of_o_number: '1-1', c_of_o_issuance_date: '09/02/26 10:00:00 AM', c_of_o_status: 'CO Issued', c_of_o_filing_type: 'Final', borough: 'Bronx', house_no: '1', street_name: 'MAIN STREET', zip_code: '10451' }]);
    expect(r.items).toHaveLength(0);
  });
});

describe('Atlanta permits: the query is right; the city layer stopped at 2026-11-19', () => {
  const ATL = ARCGIS_DATASETS.find((d) => d.id === 'arcgis-atlanta-permits')! as ArcgisDataset;
  it('still reads Opend (unchanged on the live layer) and records the stall', () => {
    expect(ATL.dateField).toBe('Opend');
    expect(ATL.checkedOn).toBe('2026-12-01');
    expect(ATL.note).toMatch(/STOPPED UPDATING/);
    expect(buildArcgisQuery(ATL, NOW).get('where')).toMatch(/Opend/);
  });
});
