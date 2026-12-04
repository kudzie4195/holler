import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildArcgisAdapter, fieldReadWhy, layerMismatchLine, layerSchemaCheck, resetArcgisFieldCache } from '@/lib/signals/adapters/arcgis';
import { ARCGIS_DATASETS } from '@/lib/signals/adapters/arcgis-datasets';
import { buildSocrataAdapter, datasetColumnNames, resetSocrataViewCache, socrataRefusedLine } from '@/lib/signals/adapters/socrata';
import { SOCRATA_DATASETS } from '@/lib/signals/adapters/socrata-datasets';
import { actualNamesPhrase, isSchemaLine, SCHEMA_ERROR_MAX, SCHEMA_NAMES_CAP } from '@/lib/signals/schema-check';
import { nextHealthRow, sanitizeHealthError } from '@/lib/signals/health';
import { classifyProblem, condenseProblems, planHealth, renderHealthEmail } from '@/lib/email/health';
import type { AdapterContext } from '@/lib/signals/types';

/**
 * Round 37, part B: when an ArcGIS layer or a Socrata dataset stops matching the config, the run's error says what the layer or dataset
 * REALLY has ("expected X; the layer now has: A, B, C"), names only, at most 60, so the next fix needs no web access. The same text has to
 * survive the scan log, the run error, the health row and the owner email whole.
 */
const NOW = new Date('2026-11-29T21:15:00Z');
const layer = (id: string) => ARCGIS_DATASETS.find((d) => d.id === id)!;
const dataset = (id: string) => SOCRATA_DATASETS.find((d) => d.id === id)!;
const ERROR_LIKE = /\b(error|failed|failure|timeout|timed out|http\s?[45]\d\d|status\s?[45]\d\d)\b/i; // lib/signals/run.ts ERROR_LOG

const SECRET_WAS = process.env.HOLLER_BUILDING_REF_SECRET;
beforeEach(() => {
  resetArcgisFieldCache();
  resetSocrataViewCache();
  process.env.HOLLER_BUILDING_REF_SECRET = 'test-secret-for-r37'; // a hashed-id dataset sends nothing without a key
});
afterEach(() => {
  if (SECRET_WAS === undefined) delete process.env.HOLLER_BUILDING_REF_SECRET;
  else process.env.HOLLER_BUILDING_REF_SECRET = SECRET_WAS;
});

function arcCtx(answer: (url: string) => Response | Promise<Response>) {
  const logs: string[] = [];
  const urls: string[] = [];
  const c: AdapterContext = {
    since: NOW,
    now: NOW,
    env: {},
    log: (m) => logs.push(m),
    fetch: (async (u: unknown) => {
      urls.push(String(u));
      return answer(String(u));
    }) as typeof fetch,
  };
  return { c, logs, urls };
}
const fields = (spec: Record<string, string>) => ({ fields: Object.entries(spec).map(([name, type]) => ({ name, type })) });

describe('actualNamesPhrase', () => {
  it('lists names sorted, at most 60, with the rest counted', () => {
    const names = Array.from({ length: 75 }, (_, i) => `COL_${String(i).padStart(2, '0')}`);
    const p = actualNamesPhrase('layer', names)!;
    expect(p.startsWith('the layer now has: COL_00, COL_01')).toBe(true);
    expect(p.split(', ').length).toBe(SCHEMA_NAMES_CAP + 0 + 0 + 1 - 1 + 1); // 60 names, the last carries ", and 15 more"
    expect(p.endsWith(', and 15 more')).toBe(true);
  });
  it('puts the names that look like a missing column first when more names exist than fit', () => {
    const names = [...Array.from({ length: 70 }, (_, i) => `AAA_${i}`), 'ISSUE_DATE_TXT', 'PERMIT_ID'];
    const p = actualNamesPhrase('layer', names, ['ISSUDATE', 'ID'])!;
    // "issudate" has no shared token with ISSUE_DATE_TXT, but the token "id" is shorter than 3 and ignored; "issudate" itself is the only token.
    expect(p.includes('ISSUE_DATE_TXT')).toBe(false);
    const q = actualNamesPhrase('layer', names, ['ISSUE_DATE', 'PERMIT_ID'])!;
    expect(q.startsWith('the layer now has: ISSUE_DATE_TXT, PERMIT_ID')).toBe(true);
  });
  it('drops anything that is not a plain column name, so a value can never ride along', () => {
    const p = actualNamesPhrase('dataset', ['permit_number', 'John Smith, 555-0100', "o'brien", 'a;b', '', 'x'.repeat(80), ':id'])!;
    expect(p).toBe('the dataset now has: :id, permit_number');
    expect(actualNamesPhrase('layer', [])).toBeNull();
    expect(actualNamesPhrase('layer', null)).toBeNull();
  });
});

describe('ArcGIS: the five layers of the 2026-11-29 run, as the next run will report them', () => {
  // Round 46: Miami-Dade and Tempe were remapped from these very lines; the 2026-11-29 configs are replayed here (PRE_R46).
  it('arcgis-miamidade-permits: expected ID, ISSUDATE, and what the layer has', async () => {
    const ds = { ...layer('arcgis-miamidade-permits'), idField: 'ID', dateField: 'ISSUDATE' };
    const { c, logs, urls } = arcCtx(() => new Response(JSON.stringify(fields({ OBJECTID: 'esriFieldTypeOID', PROCNUM: 'esriFieldTypeString', ISSUED_DATE: 'esriFieldTypeDate', DESC1: 'esriFieldTypeString' })), { status: 200 }));
    expect(await buildArcgisAdapter(ds).fetch(c)).toEqual([]);
    expect(urls).toHaveLength(1); // the field list only, no data query
    expect(logs).toEqual([`error: schema mismatch: expected ID, ISSUDATE; the layer now has: DESC1, ISSUED_DATE, OBJECTID, PROCNUM (arcgis-miamidade-permits: from the layer's field list; no query sent)`]);
  });

  it('arcgis-tempe-permits: a text date also lists the layer date columns', async () => {
    const ds = { ...layer('arcgis-tempe-permits'), dateField: 'IssuedDate' };
    const spec: Record<string, string> = { PermitNum: 'esriFieldTypeString', IssuedDate: 'esriFieldTypeString', Description: 'esriFieldTypeString', IssuedDateTime: 'esriFieldTypeDate', LastUpdate: 'esriFieldTypeDate' };
    const { c, logs } = arcCtx(() => new Response(JSON.stringify(fields(spec)), { status: 200 }));
    await buildArcgisAdapter(ds).fetch(c);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toBe("error: schema mismatch: IssuedDate is text, not a date field; date columns in the layer: IssuedDateTime, LastUpdate; the layer now has: IssuedDate, IssuedDateTime, Description, LastUpdate, PermitNum (arcgis-tempe-permits: from the layer's field list; no query sent)");
    expect(ERROR_LIKE.test(logs[0])).toBe(true); // run.ts makes it a source error
  });

  it('arcgis-phoenix-violations and arcgis-phoenix-liquor-business name what they expected', async () => {
    for (const [id, want] of [['arcgis-phoenix-violations', 'expected CASE_NUMBER, OPEN_DATE;'], ['arcgis-phoenix-liquor-business', 'expected LICENSE_NUMBER, ISSUE_DATE;']] as const) {
      resetArcgisFieldCache();
      const { c, logs } = arcCtx(() => new Response(JSON.stringify(fields({ OBJECTID: 'esriFieldTypeOID', CASENUM: 'esriFieldTypeString', OPENED: 'esriFieldTypeDate' })), { status: 200 }));
      await buildArcgisAdapter(layer(id)).fetch(c);
      expect(logs[0], id).toContain(`schema mismatch: ${want} the layer now has: `);
      for (const n of ['CASENUM', 'OBJECTID', 'OPENED']) expect(logs[0], id).toContain(n);
      expect(logs[0], id).toContain(`(${id}: from the layer's field list; no query sent)`);
    }
  });

  it('arcgis-houston-311: an unreadable field list says why (HTTP status, ArcGIS error code, not JSON, no fields, timeout)', async () => {
    const ds = layer('arcgis-houston-311');
    const cases: [string, () => Response | Promise<Response>, string][] = [
      ['HTTP 403', () => new Response('no', { status: 403 }), 'HTTP 403'],
      ['an ArcGIS error', () => new Response(JSON.stringify({ error: { code: 499, message: 'Token Required' } }), { status: 200 }), 'an ArcGIS error (code 499)'],
      ['no fields', () => new Response(JSON.stringify({ name: 'x', type: 'Feature Layer' }), { status: 200 }), 'no field list in the answer (top-level keys: name, type)'],
      ['html', () => new Response('<html>', { status: 200 }), 'the answer was not JSON'],
      ['timeout', () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, 'timed out after 8 s'],
    ];
    for (const [label, answer, why] of cases) {
      resetArcgisFieldCache();
      const { c, logs } = arcCtx(answer);
      await buildArcgisAdapter(ds).fetch(c);
      expect(logs, label).toEqual([`error: arcgis-houston-311: could not read the layer's field list; no query sent this run (why: ${why})`]);
      expect(fieldReadWhy(ds), label).toBe(why);
    }
  });

  it('layerSchemaCheck still answers the same problem text; the names ride in layerMismatchLine only', () => {
    const ds = { ...layer('arcgis-miamidade-permits'), idField: 'ID', dateField: 'ISSUDATE' };
    const r = layerSchemaCheck(ds, { names: new Set(['A', 'B']), types: new Map() })!;
    expect(r.problem).toBe('expected ID, ISSUDATE');
    expect(layerMismatchLine(ds, r)).toContain('the layer now has: A, B');
  });
});

describe('Socrata: a 400 on the column list reads the dataset own column list once', () => {
  function portal(columns: string[] | 'down', dataStatus = 400) {
    const calls: string[] = [];
    const logs: string[] = [];
    const fetchImpl = (async (u: unknown) => {
      const url = String(u);
      calls.push(url);
      if (url.includes('/api/views/')) {
        if (columns === 'down') return new Response('nope', { status: 403 });
        return new Response(JSON.stringify({ columns: [{ fieldName: ':id' }, ...columns.map((fieldName) => ({ fieldName }))] }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'query.soql.no-such-column', message: 'No such column: received_date' }), { status: dataStatus });
    }) as typeof fetch;
    const c: AdapterContext = { since: NOW, now: NOW, env: { HOLLER_BUILDING_REF_SECRET: 'test-secret-for-r37' }, log: (m) => logs.push(m), fetch: fetchImpl };
    return { c, calls, logs };
  }

  it('socrata-tabc-dallas-business: the missing columns, then the dataset columns, before the parenthesis that names the source', async () => {
    const ds = { ...dataset('socrata-tabc-dallas-business'), dateField: 'received_date' }; // the 2026-11-29 config (round 46: submission_date)
    // Round 46: the proposed-location columns the config now reads are listed too, so received_date is the one missing column again.
    const p = portal(['application_id', 'received', 'license_type', 'trade_name', 'address', 'city', 'zip', 'county', 'ownership_type', 'proposed_loc_line_1', 'proposed_city', 'proposed_zip', 'proposed_county']);
    expect(await buildSocrataAdapter(ds).fetch(p.c)).toEqual([]);
    expect(p.logs).toHaveLength(1);
    expect(p.logs[0]).toBe('error: schema mismatch: the portal refused the column list; expected received_date; the dataset now has: received, address, application_id, city, county, license_type, ownership_type, proposed_city, proposed_county, proposed_loc_line_1, proposed_zip, trade_name, zip (socrata-tabc-dallas-business: HTTP 400; No such column: received_date)');
    expect(p.calls.filter((u) => u.includes('/api/views/'))).toEqual(['https://data.texas.gov/api/views/mxm5-tdpj.json']);
  });

  it('two sources on one dataset (txsales Dallas and Houston) cost one metadata read', async () => {
    const p = portal(['taxpayer_number', 'outlet_number', 'outlet_permit_issue_date', 'outlet_zip_code', 'outlet_naics_code', 'outlet_county_code', 'taxpayer_org_type']);
    await buildSocrataAdapter(dataset('socrata-txsales-dallas-business')).fetch(p.c);
    await buildSocrataAdapter(dataset('socrata-txsales-houston-business')).fetch(p.c);
    expect(p.calls.filter((u) => u.includes('/api/views/'))).toHaveLength(1);
    for (const l of p.logs) {
      // Round 46: the config now asks for taxpayer_organization_type (the real name); this portal fake still lacks it.
      expect(l).toMatch(/^error: schema mismatch: the portal refused the column list; expected [^;]*taxpayer_organization_type[^;]*; the dataset now has: /);
      expect(l).toContain('taxpayer_org_type'); // the column that was renamed is in the list the owner sees
    }
  });

  it('an unreadable column list is said inside the parenthesis, and the line still starts as it always did', async () => {
    const p = portal('down');
    await buildSocrataAdapter(dataset('socrata-nyc-occupancy-permits')).fetch(p.c);
    expect(p.logs).toEqual(['error: schema mismatch: the portal refused the column list (socrata-nyc-occupancy-permits: HTTP 400; No such column: received_date; column list not readable: HTTP 403)']);
  });

  it('a source that is working never reads the metadata', async () => {
    const calls: string[] = [];
    const c: AdapterContext = { since: NOW, now: NOW, env: { HOLLER_BUILDING_REF_SECRET: 'test-secret-for-r37' }, log: () => undefined, fetch: (async (u: unknown) => (calls.push(String(u)), new Response('[]', { status: 200 }))) as typeof fetch };
    await buildSocrataAdapter(dataset('socrata-nyc-occupancy-permits')).fetch(c);
    expect(calls.some((u) => u.includes('/api/views/'))).toBe(false);
  });

  it('datasetColumnNames: no system columns, names cached six hours, a failure cached too', async () => {
    let n = 0;
    const f = (async () => (n++, new Response(JSON.stringify({ columns: [{ fieldName: ':id' }, { fieldName: '@computed' }, { fieldName: 'a' }, { fieldName: 'b' }, {}] }), { status: 200 }))) as unknown as typeof fetch;
    const ds = { domain: 'x.example.gov', datasetId: 'abcd-1234' };
    expect((await datasetColumnNames(ds, f, {}, NOW)).names).toEqual(['a', 'b']);
    expect((await datasetColumnNames(ds, f, {}, new Date(NOW.getTime() + 3_600_000))).names).toEqual(['a', 'b']);
    expect(n).toBe(1);
    expect((await datasetColumnNames(ds, f, {}, new Date(NOW.getTime() + 7 * 3_600_000))).names).toEqual(['a', 'b']);
    expect(n).toBe(2);
  });

  it('socrataRefusedLine caps the dataset names at 60', () => {
    const names = Array.from({ length: 90 }, (_, i) => `c${String(i).padStart(2, '0')}`);
    const l = socrataRefusedLine({ id: 'socrata-x' }, { names }, ['zzz'], '');
    expect(l).toContain('expected zzz; the dataset now has: c00');
    expect(l).toContain(', and 30 more (socrata-x: HTTP 400)');
    expect(l.length).toBeLessThan(SCHEMA_ERROR_MAX);
  });
});

describe('the same line survives the scan log, the health row and the owner email whole', () => {
  const names = Array.from({ length: 45 }, (_, i) => `COLUMN_NAME_${String(i).padStart(2, '0')}`);
  const line = `error: schema mismatch: expected ID, ISSUDATE; ${actualNamesPhrase('layer', names)} (arcgis-miamidade-permits: from the layer's field list; no query sent)`;

  it('fits in the stored limit and is recognised as a names line', () => {
    expect(line.length).toBeGreaterThan(750);
    expect(line.length).toBeLessThan(SCHEMA_ERROR_MAX);
    expect(isSchemaLine(line)).toBe(true);
    expect(isSchemaLine('error: usaspending HTTP 500')).toBe(false);
  });

  it('the health row is cut to 300 (holler_source_health_error_len CHECK) and keeps the closing source name; the full line stays in the scan run error', () => {
    const cut = sanitizeHealthError(line)!;
    expect(cut.length).toBeLessThanOrEqual(300);
    expect(cut.startsWith('error: schema mismatch: expected ID, ISSUDATE; the layer now has: COLUMN_NAME_00')).toBe(true);
    expect(cut.endsWith("(arcgis-miamidade-permits: from the layer's field list; no query sent)")).toBe(true);
    expect(sanitizeHealthError(`error: ${'x'.repeat(500)}`)!.length).toBe(300);
    expect(nextHealthRow(undefined, { source: 'arcgis-miamidade-permits', ok: false, error: line, rowsSeen: 0, rowsNew: 0, latestRecordAt: null }, NOW).last_error!.length).toBeLessThanOrEqual(300);
  });

  it('planHealth keeps the whole line for the owner, not 140 characters', () => {
    const report = planHealth({
      adapters: [{ id: 'arcgis-miamidade-permits', label: 'x', kind: 'permit', cadenceMinutes: 360 }],
      runs: [{ source: 'arcgis-miamidade-permits', started_at: NOW.toISOString(), fetched: 0, inserted: 0, error: line }],
      counts: { newSignups24h: 0, activeSubscribers: 0, trialing: 0, usersEmailed24h: 0 },
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(report.problems).toContain(`arcgis-miamidade-permits: errored on its latest run: ${line}`);
    expect(classifyProblem(report.problems[0])).toMatchObject({ kind: 'errored', id: 'arcgis-miamidade-permits' });
    const mail = renderHealthEmail(report);
    expect(mail.text).toContain('expected ID, ISSUDATE; the layer now has: COLUMN_NAME_00');
    expect(mail.text).toContain('COLUMN_NAME_44');
    expect(mail.html).toContain('COLUMN_NAME_44');
  });

  it('two sources with the same cause group into one line that keeps the names; different layers stay on their own lines; nothing is cut without a name', () => {
    const a = `socrata-txsales-dallas-business: errored on its latest run: error: schema mismatch: the portal refused the column list; expected taxpayer_organizational_type; the dataset now has: a, b, c (socrata-txsales-dallas-business: HTTP 400; No such column x)`;
    const b = a.replaceAll('dallas', 'houston');
    const c = `arcgis-miamidade-permits: errored on its latest run: ${line}`;
    const out = condenseProblems([a, b, c], 25);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^2 sources errored on their latest run \(schema mismatch: the portal refused the column list; expected taxpayer_organizational_type; the dataset now has: a, b, c\): socrata-txsales-dallas-business, socrata-txsales-houston-business/);
    expect(out[1]).toBe(c);
    // Past the line cap the closing line names every source that is not shown.
    const many = Array.from({ length: 30 }, (_, i) => `arcgis-s${i}: errored on its latest run: error: schema mismatch: expected X${i}; the layer now has: A${i}, B${i} (arcgis-s${i}: from the layer's field list; no query sent)`);
    const cut = condenseProblems(many, 5);
    expect(cut).toHaveLength(6);
    expect(cut[5]).toMatch(/^\.\.\.and 25 more: arcgis-s5, /);
    expect(cut[5]).toContain('arcgis-s29');
  });
});
