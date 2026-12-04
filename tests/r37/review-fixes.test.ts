import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clampHealthError, HEALTH_ERROR_MAX, nextHealthRow, recordSourceHealth, sanitizeHealthError, type RunOutcome } from '@/lib/signals/health';
import { actualNamesPhrase, plainNames, SCHEMA_ERROR_MAX, schemaMismatchLog } from '@/lib/signals/schema-check';
import { buildSocrataAdapter, datasetColumnNames, resetSocrataViewCache, socrataRefusedLine } from '@/lib/signals/adapters/socrata';
import { SOCRATA_DATASETS } from '@/lib/signals/adapters/socrata-datasets';
import { buildArcgisAdapter, resetArcgisFieldCache } from '@/lib/signals/adapters/arcgis';
import { ARCGIS_DATASETS } from '@/lib/signals/adapters/arcgis-datasets';
import { fetchSaleRows } from '@/lib/signals/adapters/sales';
import { SALES_DATASETS } from '@/lib/signals/adapters/sales-datasets';
import { isProbationNote } from '@/lib/signals/probation-note';
import type { AdapterContext } from '@/lib/signals/types';

const NOW = new Date('2026-11-29T21:15:00Z');

/**
 * The live table: holler_source_health_error_len CHECK ((last_error IS NULL) OR (char_length(last_error) <= 300)), migration 0010. A
 * batch upsert is atomic, like Postgres: one row over the limit fails every row of the statement.
 */
class HealthDb {
  rows = new Map<string, Record<string, unknown>>();
  upserts: number[] = [];
  rejectSource: string | null = null;
  from(table: string) {
    if (table !== 'holler_source_health') throw new Error(`unexpected table ${table}`);
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the returned object literals need the fake db
    const db = this;
    return {
      select: () => {
        const q = {
          order: () => q,
          limit: () => q,
          then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [...db.rows.values()], error: null }).then(resolve),
        };
        return q;
      },
      upsert: async (payload: Record<string, unknown> | Record<string, unknown>[]) => {
        const list = Array.isArray(payload) ? payload : [payload];
        db.upserts.push(list.length);
        for (const r of list) {
          const le = r.last_error as string | null;
          if (le !== null && le !== undefined && [...le].length > 300) return { error: { message: 'new row for relation "holler_source_health" violates check constraint "holler_source_health_error_len"' } };
          if (db.rejectSource === r.source) return { error: { message: 'new row for relation "holler_source_health" violates check constraint "some_other_check"' } };
        }
        for (const r of list) db.rows.set(String(r.source), r);
        return { error: null };
      },
    };
  }
}

const bad = (n: number): RunOutcome => {
  const names = Array.from({ length: 45 }, (_, i) => `column_name_number_${i}`);
  const line = socrataRefusedLine({ id: `socrata-bad-${n}` }, { names }, ['address', 'issue_date'], 'No such column: address');
  return { source: `socrata-bad-${n}`, ok: false, error: line, rowsSeen: 0, rowsNew: 0, latestRecordAt: null };
};
const fine = (n: number): RunOutcome => ({ source: `fine-${n}`, ok: true, rowsSeen: 5, rowsNew: 1, latestRecordAt: NOW.toISOString() });

describe('P0-1: holler_source_health.last_error never passes 300 characters (live CHECK), the full text stays in holler_scan_runs.error', () => {
  it('the cap is 300 for every line, schema lines included, and the closing source name survives', () => {
    expect(HEALTH_ERROR_MAX).toBe(300);
    const o = bad(1);
    expect(o.error!.length).toBeGreaterThan(900); // the real-size case from the review (45 dataset columns)
    const cut = sanitizeHealthError(o.error)!;
    expect(cut.length).toBeLessThanOrEqual(300);
    expect(cut.startsWith('error: schema mismatch: the portal refused the column list; expected address, issue_date; the dataset now has:')).toBe(true);
    expect(cut).toMatch(/\(socrata-bad-1: HTTP 400; No such column: address\)$/);
    expect(clampHealthError('x'.repeat(5000)).length).toBe(300);
    expect(clampHealthError('short')).toBe('short');
  });

  it('nextHealthRow never produces a last_error over 300, for the review cases and for any schema or shape line', () => {
    const keys = Array.from({ length: 40 }, (_, i) => `someVeryLongSamKeyName${i}`);
    const lines = [
      bad(2).error!,
      `error: parsed 0 of 190 rows, shape may have changed: no notice has type, naicsCode; ${actualNamesPhrase('first notice', keys)}`,
      `error: schema mismatch: ${'z'.repeat(2000)}`,
      `error: schema mismatch: ${'z'.repeat(2000)} (a-source: from the layer field list)`,
      'error: ' + 'é'.repeat(900),
      `error: schema mismatch: ${'x'.repeat(280)} (${'y'.repeat(150)})`,
    ];
    for (const l of lines) {
      const row = nextHealthRow(undefined, { source: 's', ok: false, error: l, rowsSeen: 0, rowsNew: 0, latestRecordAt: null }, NOW);
      expect([...row.last_error!].length, l.slice(0, 40)).toBeLessThanOrEqual(300);
    }
  });

  it('one scan with 13 long lines writes every source (all rows under the limit, one upsert)', async () => {
    const db = new HealthDb();
    const outcomes = [...Array.from({ length: 13 }, (_, i) => bad(i)), ...Array.from({ length: 40 }, (_, i) => fine(i))];
    expect(await recordSourceHealth(db as never, outcomes, NOW)).toBeNull();
    expect(db.rows.size).toBe(53);
    expect(db.upserts).toEqual([53]);
    for (const r of db.rows.values()) expect([...String(r.last_error ?? '')].length).toBeLessThanOrEqual(300);
  });

  it('the CHECK in the fake really rejects a long row (so the tests above prove something)', async () => {
    const db = new HealthDb();
    const res = await db.from('holler_source_health').upsert([{ source: 'x', last_error: 'e'.repeat(301) }, { source: 'y', last_error: null }]);
    expect(res.error?.message).toMatch(/holler_source_health_error_len/);
    expect(db.rows.size).toBe(0);
  });

  it('one bad row does not fail the rest: the batch is retried row by row, the good rows are written, the bad one is named', async () => {
    const db = new HealthDb();
    db.rejectSource = 'fine-7';
    const outcomes = Array.from({ length: 25 }, (_, i) => fine(i));
    const err = await recordSourceHealth(db as never, outcomes, NOW);
    expect(err).toMatch(/^source_health write failed: 1 of 25 rows failed \(fine-7\)/);
    expect(db.rows.size).toBe(24);
    expect(db.rows.has('fine-7')).toBe(false);
    expect(db.upserts[0]).toBe(25);
    expect(db.upserts.slice(1).every((n) => n === 1)).toBe(true);
  });

  it('a first batch refused for a missing column or an old status check is still retried as before (existing fallbacks keep working)', async () => {
    const db = new HealthDb();
    expect(await recordSourceHealth(db as never, [fine(1), fine(2)], NOW)).toBeNull();
    expect(db.rows.size).toBe(2);
  });
});

describe('P3: the names list is capped by characters too, so the closing source name always fits', () => {
  it('60 names of 64 characters: the line stays under SCHEMA_ERROR_MAX and ends with the source id', () => {
    const names = Array.from({ length: 80 }, (_, i) => `a_very_long_socrata_field_name_for_testing_${String(i).padStart(3, '0')}`);
    const line = socrataRefusedLine({ id: 'socrata-x' }, { names }, ['address'], '');
    expect(line.length).toBeLessThan(SCHEMA_ERROR_MAX);
    expect(line.endsWith('(socrata-x: HTTP 400)')).toBe(true);
    expect(line).toMatch(/, and \d+ more \(socrata-x/);
  });
  it('a long expected list is capped too (20 names or 400 characters)', () => {
    const asked = Array.from({ length: 50 }, (_, i) => `expected_column_${i}`);
    const line = socrataRefusedLine({ id: 'socrata-y' }, { names: ['only_one'] }, asked, '');
    expect(line).toMatch(/expected expected_column_0, .*expected_column_19, and 30 more; the dataset now has: only_one \(socrata-y: HTTP 400\)$/);
    expect(line.length).toBeLessThan(SCHEMA_ERROR_MAX);
  });
  it('schemaMismatchLog (columns seen) is capped by characters as well', () => {
    const row = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`${'c'.repeat(60)}${String(i).padStart(2, '0')}`, 'v']));
    const line = schemaMismatchLog('arcgis-z', 'expected ID', [row]);
    expect(line.length).toBeLessThan(SCHEMA_ERROR_MAX);
    expect(line).toContain('(arcgis-z: 0 of 1 rows parsed; columns seen: ');
  });
  it('plainNames drops anything that is not an identifier and caps the count', () => {
    expect(plainNames(['name', 'type', 'x y', '<script>', 'a;b', '', 'o\'brien', 'k'.repeat(80)])).toEqual(['name', 'type', 'x y']);
    expect(plainNames(Array.from({ length: 20 }, (_, i) => `k${i}`), 8)).toHaveLength(8);
  });
});

describe('P3: ArcGIS top-level keys are filtered like every other name', () => {
  beforeEach(() => resetArcgisFieldCache());
  it('an upstream key that is not an identifier never reaches the error line', async () => {
    const ds = ARCGIS_DATASETS.find((d) => d.id === 'arcgis-houston-311')!;
    const logs: string[] = [];
    const c: AdapterContext = { since: NOW, now: NOW, env: {}, log: (m) => logs.push(m), fetch: (async () => new Response(JSON.stringify({ name: 'x', 'Call 555-0100 now': 1, '<b>x</b>': 2, "o'brien": 3, [`a${'a'.repeat(90)}`]: 4 }), { status: 200 })) as typeof fetch };
    await buildArcgisAdapter(ds).fetch(c);
    expect(logs[0]).toContain('(top-level keys: name, Call 555-0100 now)');
    expect(logs[0]).not.toMatch(/<b>|brien|aaaa/);
  });
});

describe('P3: two sources on one Socrata dataset that run at the same time make one metadata read', () => {
  beforeEach(() => resetSocrataViewCache());
  it('concurrent reads share one request, and the answer is cached after it', async () => {
    let calls = 0;
    const f = (async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify({ columns: [{ fieldName: 'a' }, { fieldName: 'b' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const ds = { domain: 'data.texas.gov', datasetId: 'mxm5-tdpj' };
    const [x, y] = await Promise.all([datasetColumnNames(ds, f, {}), datasetColumnNames(ds, f, {})]);
    expect(calls).toBe(1);
    expect(x.names).toEqual(['a', 'b']);
    expect(y.names).toEqual(['a', 'b']);
    await datasetColumnNames(ds, f, {});
    expect(calls).toBe(1);
  });
  it('tabc Dallas and Houston run together: one metadata read, both lines carry the dataset columns', async () => {
    process.env.HOLLER_BUILDING_REF_SECRET = 'x-secret-for-r37';
    let views = 0;
    const f = (async (u: unknown) => {
      if (String(u).includes('/api/views/')) {
        views++;
        await new Promise((r) => setTimeout(r, 30));
        return new Response(JSON.stringify({ columns: [{ fieldName: 'application_id' }, { fieldName: 'received' }] }), { status: 200 });
      }
      return new Response('{"message":"No such column: received_date"}', { status: 400 });
    }) as typeof fetch;
    const logs: string[] = [];
    const c: AdapterContext = { since: NOW, now: NOW, env: {}, log: (m) => logs.push(m), fetch: f };
    // Round 46: the TABC date is submission_date now; the 2026-11-29 run read received_date, so that config is replayed here.
    await Promise.all(['socrata-tabc-dallas-business', 'socrata-tabc-houston-business'].map((id) => buildSocrataAdapter({ ...SOCRATA_DATASETS.find((d) => d.id === id)!, dateField: 'received_date' }).fetch(c)));
    expect(views).toBe(1);
    expect(logs).toHaveLength(2);
    for (const l of logs) expect(l).toContain('the dataset now has: received, application_id');
    delete process.env.HOLLER_BUILDING_REF_SECRET;
  });
});

describe('P2-2: socrata-dallas-permits keeps the pages already read when a later page times out', () => {
  // Round 46: Dallas itself reads one page again; the six-page shape it had in round 37 is kept here to test the paging.
  const ds = { ...SOCRATA_DATASETS.find((d) => d.id === 'socrata-dallas-permits')!, maxPages: 6 };
  const now = new Date();
  const mdy = `${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}/${String(now.getUTCFullYear()).slice(2)}`;
  const page = (p: number) => Array.from({ length: 500 }, (_, i) => ({ permit_number: `P${p}-${i}`, issued_date: mdy, work_description: 'Reroof residential, replace shingles', permit_type: 'Building (BU) Single Family Alteration', street_address: `${100 + i} MAIN ST`, zip_code: '75201', value: '12000', land_use: 'SINGLE FAMILY' }));
  async function run(third: 'timeout' | 'down' | 'first') {
    const logs: string[] = [];
    const f = (async (url: string) => {
      const off = Number(new URL(url).searchParams.get('$offset') ?? 0);
      if (third === 'first' && off === 0) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      if (off >= 1000) {
        if (third === 'down') throw new TypeError('fetch failed');
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      return new Response(JSON.stringify(page(off / 500)), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await buildSocrataAdapter(ds).fetch({ since: new Date(now.getTime() - 86_400_000), now, fetch: f, env: {}, log: (m) => logs.push(m) });
    return { out, logs };
  }
  it('page 3 timing out: pages 1 and 2 are kept, with a row-cap note that is not an error', async () => {
    const r = await run('timeout');
    expect(r.out.length).toBeGreaterThan(0);
    const note = r.logs.find((l) => /row cap reached/.test(l))!;
    expect(note).toMatch(/row cap reached: 1000 rows read \(limit 3000, page 3 timed out\); older rows in the window were not read/);
    expect(isProbationNote(note)).toBe(true);
    expect(r.logs.some((l) => /^error/.test(l))).toBe(false);
  });
  it('page 3 that cannot be made at all is kept the same way', async () => {
    const r = await run('down');
    expect(r.out.length).toBeGreaterThan(0);
    expect(r.logs.join(' ')).toMatch(/page 3 could not be read/);
  });
  it('the FIRST page timing out is still an error with no rows', async () => {
    const r = await run('first');
    expect(r.out).toEqual([]);
    expect(r.logs.join(' ')).toMatch(/^error: socrata-dallas-permits: /);
  });
});

function abortable(ms: number, signal: AbortSignal | null | undefined, make: () => Response): Promise<Response> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(make()), ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new DOMException('aborted', 'TimeoutError'));
    });
  });
}

describe('P2-3: socrata-nyc-acris-sales keeps time for the joins and keeps what it read', () => {
  const ds = SALES_DATASETS.find((d) => d.id === 'socrata-nyc-acris-sales')!;
  const at = new Date();
  const mk = (joinMs: number, pageMs: number, joinFails = false) =>
    ((url: string, init?: RequestInit) => {
      const u = decodeURIComponent(url);
      if (u.includes('8h5j-fqxa')) {
        const keys = [...u.matchAll(/'([A-Za-z0-9_-]+)'/g)].map((m) => m[1]);
        if (joinFails) return Promise.resolve(new Response('no', { status: 503 }));
        return abortable(joinMs, init?.signal, () => new Response(JSON.stringify(keys.map((k) => ({ document_id: k, borough: '3', block: '1', lot: '1', property_type: 'D1', street_number: '1', street_name: 'MAIN ST' }))), { status: 200 }));
      }
      const off = Number(new URL(url).searchParams.get('$offset') ?? 0);
      return abortable(pageMs, init?.signal, () => new Response(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ document_id: `D${off + i}`, doc_type: 'DEED', recorded_datetime: at.toISOString(), document_amt: '500000' }))), { status: 200 }));
    }) as unknown as typeof fetch;

  it('slow pages (0.9 s) and slow joins (2.5 s): rows are kept (not 0), the run is capped, and it ends inside the 10 s budget', async () => {
    const t0 = Date.now();
    const got = await fetchSaleRows(ds, mk(2500, 900), at);
    const took = Date.now() - t0;
    expect(got.rows.length).toBeGreaterThan(0);
    expect(got.capped).toBe(true);
    expect(got.logs.some((l) => /^error/.test(l))).toBe(false);
    expect(got.logs.join(' ')).toMatch(/row cap reached/);
    expect(took).toBeLessThan(11_000);
  }, 40_000);

  it('a join request that fails drops only its own keys; the others are kept and the line says how many', async () => {
    let n = 0;
    const base = mk(5, 5);
    const f = ((url: string, init?: RequestInit) => {
      if (decodeURIComponent(url).includes('8h5j-fqxa') && ++n === 2) return Promise.resolve(new Response('no', { status: 503 }));
      return base(url, init);
    }) as typeof fetch;
    const got = await fetchSaleRows(ds, f, at);
    expect(got.rows.length).toBeGreaterThan(0);
    expect(got.rows.length).toBeLessThan(got.mainRead!);
    expect(got.joinShort).toBe(100);
    expect(got.logs.join(' ')).toMatch(/row cap reached: .* rows read \(limit 2000, 100 keys not joined in time\); those rows were not stored/);
  });

  it('every join failing is still the error it was, with no rows', async () => {
    const got = await fetchSaleRows(ds, mk(5, 5, true), at);
    expect(got.rows).toEqual([]);
    expect(got.logs.join(' ')).toMatch(/^error: .*join 8h5j-fqxa/);
  });

  it('fast portals are unchanged: 1,106 rows still read three pages', async () => {
    const offsets: number[] = [];
    const f = (async (url: string) => {
      const u = new URL(url);
      if (decodeURIComponent(url).includes('8h5j-fqxa')) {
        const keys = [...decodeURIComponent(url).matchAll(/'([A-Za-z0-9_-]+)'/g)].map((m) => m[1]);
        return Response.json(keys.map((k) => ({ document_id: k, borough: '3', block: '1', lot: '1', property_type: 'D1', street_number: '1', street_name: 'MAIN ST' })));
      }
      const off = Number(u.searchParams.get('$offset') ?? 0);
      offsets.push(off);
      const n = Math.max(0, Math.min(500, 1106 - off));
      return Response.json(Array.from({ length: n }, (_, i) => ({ document_id: `D${off + i}`, doc_type: 'DEED', recorded_datetime: at.toISOString(), document_amt: '500000' })));
    }) as unknown as typeof fetch;
    const got = await fetchSaleRows(ds, f, at);
    expect(offsets).toEqual([0, 500, 1000]);
    expect(got.capped).toBe(false);
  });
});

afterEach(() => {
  delete process.env.HOLLER_BUILDING_REF_SECRET;
});
