import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSocrataAdapter, PAGE_START_LEFT_MS, PAGING_BUDGET_MS, resetSocrataViewCache } from '@/lib/signals/adapters/socrata';
import { SOCRATA_DATASETS } from '@/lib/signals/adapters/socrata-datasets';
import { buildArcgisAdapter, resetArcgisFieldCache } from '@/lib/signals/adapters/arcgis';
import { ARCGIS_DATASETS } from '@/lib/signals/adapters/arcgis-datasets';
import { expectedColumns } from '@/lib/signals/coverage-probe';
import { fetchSaleRows, JOIN_WAVE, SALE_PAGE } from '@/lib/signals/adapters/sales';
import { SALES_DATASETS } from '@/lib/signals/adapters/sales-datasets';
import { logLine } from '@/lib/signals/adapters/bids-local';
import { localSourceById } from '@/lib/firecrawl/local-sources';
import { EXTRACT_RETRY_TIMEOUT_MS, EXTRACT_TIMEOUT_MS, LEDGER_WRITE_RESERVE_MS, RETRY_BUDGET_MS, SCAN_ADAPTER_LIMIT_MS, lastRunTimedOut, runLocalBidSource, type PipelineDeps, type PipelineReport } from '@/lib/firecrawl/pipeline';
import { resetRunSpend } from '@/lib/firecrawl/budget';
import { resetRobotsCache } from '@/lib/firecrawl/robots';
import { FirecrawlError } from '@/lib/firecrawl/client';
import { GWINNETT_LONG_TIMEOUT_FLAG, gwinnettLongTimeoutEnabled } from '@/lib/firecrawl/gwinnett-switch';
import { buildUsaSpendingBody } from '@/lib/signals/adapters/usaspending';
import { USASPENDING_MIN_WINDOW_DAYS, usaspendingWindowEnabled } from '@/lib/signals/usaspending-switch';
import { isProbationNote, isRunNote } from '@/lib/signals/probation-note';
import { quietNote } from '@/lib/signals/newest-record';
import { ENV_KEYS } from '@/lib/env';
import { FakeDb, fixtureScript, mockClient, okRobots } from '../firecrawl/fakes';
import { NOW_LIVE } from '../firecrawl/helpers';
import type { AdapterContext } from '@/lib/signals/types';

const NOW = new Date('2026-11-29T21:15:00Z');
const socrata = (id: string) => SOCRATA_DATASETS.find((d) => d.id === id)!;
const arc = (id: string) => ARCGIS_DATASETS.find((d) => d.id === id)!;
const DALLAS_ROW = {
  permit_number: 'BLD-26-000153', issued_date: '11/16/26', permit_type: 'Residential Alteration Permit', work_description: 'Re-roof composition shingles',
  land_use: 'SINGLE FAMILY', street_address: '1500 MARILLA ST', zip_code: '75201', value: '$12,000',
};

beforeEach(() => {
  resetArcgisFieldCache();
  resetSocrataViewCache();
  resetRunSpend();
  resetRobotsCache();
});
afterEach(() => vi.useRealTimers());

// Round 46: socrata-dallas-permits now orders by issue day and permit number over an exact issue-day filter (tests/signals/feed-health-r46.test.ts).
// The shared paging rule it proved in round 37 (date DESC, id tiebreak) stays, tested on the same dataset without that order and filter.
const DALLAS_PAGED = () => ({ ...socrata('socrata-dallas-permits'), maxPages: 6, orderBy: undefined, extraWhereAt: undefined });
describe('row cap: a six-page Socrata probation dataset (Dallas shape) reads up to six pages and stops on a short page', () => {
  function dallasPortal(total: number) {
    const offsets: number[] = [];
    const logs: string[] = [];
    const c: AdapterContext = {
      since: NOW, now: NOW, env: {}, log: (m) => logs.push(m),
      fetch: (async (u: unknown) => {
        const q = new URL(String(u)).searchParams;
        const off = Number(q.get('$offset') ?? 0);
        offsets.push(off);
        const n = Math.max(0, Math.min(Number(q.get('$limit')), total - off));
        return new Response(JSON.stringify(Array.from({ length: n }, (_, i) => ({ ...DALLAS_ROW, permit_number: `N-${off + i}` }))), { status: 200 });
      }) as typeof fetch,
    };
    return { c, offsets, logs };
  }
  it('1200 rows: three requests (500, 500, 200), no cap note', async () => {
    const p = dallasPortal(1200);
    await buildSocrataAdapter(DALLAS_PAGED()).fetch(p.c);
    expect(p.offsets).toEqual([0, 500, 1000]);
    expect(p.logs.join(' ')).not.toMatch(/row cap/);
  });
  it('a window with more than 3000 rows reads six pages and says what was not read', async () => {
    const p = dallasPortal(4000);
    await buildSocrataAdapter(DALLAS_PAGED()).fetch(p.c);
    expect(p.offsets).toEqual([0, 500, 1000, 1500, 2000, 2500]);
    expect(p.logs.join(' ')).toMatch(/row cap reached: 3000 rows read \(limit 3000\)/);
  });
  it('every page orders by :updated_at with the id as the tiebreak, so no row is read twice or skipped between pages', async () => {
    const urls: string[] = [];
    const c: AdapterContext = { since: NOW, now: NOW, env: {}, log: () => undefined, fetch: (async (u: unknown) => (urls.push(String(u)), new Response('[]', { status: 200 }))) as typeof fetch };
    await buildSocrataAdapter(DALLAS_PAGED()).fetch(c);
    expect(new URL(urls[0]).searchParams.get('$order')).toBe(':updated_at DESC, permit_number');
  });
  it('the paging guard: a probation source starts no further page with less than PAGE_START_LEFT_MS left of PAGING_BUDGET_MS', () => {
    expect(PAGING_BUDGET_MS - PAGE_START_LEFT_MS).toBeLessThan(12_000); // under the scan's 12 s probation limit, with room to finish
  });
});

describe('row cap: socrata-nyc-acris-sales reads up to four pages and joins in waves', () => {
  const ds = SALES_DATASETS.find((d) => d.id === 'socrata-nyc-acris-sales')!;
  function acris(total: number) {
    const masterOffsets: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const doFetch = (async (u: unknown) => {
      const url = new URL(String(u));
      if (url.pathname.includes('bnx9-e6tj')) {
        const off = Number(url.searchParams.get('$offset') ?? 0);
        masterOffsets.push(off);
        const n = Math.max(0, Math.min(Number(url.searchParams.get('$limit')), total - off));
        return Response.json(Array.from({ length: n }, (_, i) => ({ document_id: String(2026111000000000 + off + i), doc_type: 'DEED', recorded_datetime: '2026-11-10T00:00:00.000', document_amt: '640000' })));
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      const ids = [...decodeURIComponent(url.search).matchAll(/\b\d{16}\b/g)].map((m) => m[0]);
      return Response.json(ids.map((document_id) => ({ document_id, borough: '4', block: '100', lot: '7', property_type: 'SC', street_number: '3412', street_name: 'N LAKEWOOD AVE', unit: '' })));
    }) as typeof fetch;
    return { doFetch, masterOffsets, maxInFlight: () => maxInFlight };
  }
  it('the live case, 1,106 rows in the window: three pages, no cap note, the join never runs more than a wave at once', async () => {
    const a = acris(1106);
    const got = await fetchSaleRows(ds, a.doFetch, NOW);
    expect(a.masterOffsets).toEqual([0, SALE_PAGE, SALE_PAGE * 2]);
    expect(got.mainRead).toBe(1106);
    expect(got.capped).toBe(false);
    expect(got.logs.join(' ')).not.toMatch(/row cap/);
    expect(a.maxInFlight()).toBeLessThanOrEqual(JOIN_WAVE);
    expect(a.maxInFlight()).toBeGreaterThan(1);
    expect(got.rows).toHaveLength(1106);
  });
  it('a window of more than 2000 rows reads four pages and says so', async () => {
    const a = acris(5000);
    const got = await fetchSaleRows(ds, a.doFetch, NOW);
    expect(a.masterOffsets).toHaveLength(4);
    expect(got.capped).toBe(true);
    expect(got.logs.join(' ')).toMatch(/row cap reached: 2000 rows read \(limit 2000\)/);
  });
});

describe('bids-gwinnett: a timed-out extraction is retried with a longer limit on the next daily run (one call, no extra), behind HOLLER_GWINNETT_LONG_TIMEOUT_ENABLED', () => {
  const GW = localSourceById('bids-gwinnett')!;
  const BOTH = { HOLLER_BIDS_ENABLED: '1', HOLLER_LOCAL_BIDS_ENABLED: '1', FIRECRAWL_API_KEY: 'fc-test-key-0000000000' };
  const ON = { ...BOTH, [GWINNETT_LONG_TIMEOUT_FLAG]: '1' };
  const deps = (client: ReturnType<typeof mockClient>, db: FakeDb, over: Partial<PipelineDeps> = {}): PipelineDeps => ({ fetch: okRobots(), env: { ...BOTH }, now: NOW_LIVE, log: () => undefined, db: db as never, makeClient: () => client.client, ...over });
  const pending = (db: FakeDb, error = 'error: bids-gwinnett: extract_failed (timeout 408)') => {
    db.rows.push({ id: 1, source: '_fc:bids-gwinnett', started_at: '2026-11-28T10:00:00.000Z', finished_at: '2026-11-28T10:00:00.000Z', fetched: 1, inserted: 0, matched: 0, error: 'pending' });
    db.rows.push({ id: 2, source: 'bids-gwinnett', started_at: '2026-11-28T10:00:00.000Z', finished_at: '2026-11-28T10:00:30.000Z', fetched: 0, inserted: 0, matched: 0, error });
    return db;
  };

  it('the switch is off unless 1, true, on or yes', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'no', 'enabled']) expect(gwinnettLongTimeoutEnabled(v), String(v)).toBe(false);
    for (const v of ['1', 'true', 'TRUE', 'on', 'Yes', ' 1 ']) expect(gwinnettLongTimeoutEnabled(v), v).toBe(true);
  });

  it('the limits keep 3 s of the scan\'s 40 s for the ledger write', () => {
    expect(LEDGER_WRITE_RESERVE_MS).toBe(3_000);
    expect(RETRY_BUDGET_MS + LEDGER_WRITE_RESERVE_MS).toBe(SCAN_ADAPTER_LIMIT_MS);
    expect(EXTRACT_RETRY_TIMEOUT_MS).toBeLessThanOrEqual(RETRY_BUDGET_MS - 2_000);
    expect(EXTRACT_RETRY_TIMEOUT_MS).toBeGreaterThan(EXTRACT_TIMEOUT_MS);
  });

  it('lastRunTimedOut reads the scan error words', () => {
    expect(lastRunTimedOut({ error: 'error: bids-gwinnett: extract_failed (timeout 408)' })).toBe(true);
    expect(lastRunTimedOut({ error: 'timeout' })).toBe(true);
    expect(lastRunTimedOut({ error: 'error: bids-gwinnett: extract_failed (server_error 503)' })).toBe(false);
    expect(lastRunTimedOut({ error: null })).toBe(false);
    expect(lastRunTimedOut(null)).toBe(false);
  });

  it('SWITCH OFF (production today): pending after a timeout keeps the old limit, no note, no ledger or scan-row read for it', async () => {
    const c = mockClient(fixtureScript('bids-gwinnett', 'same'));
    const r = await runLocalBidSource(GW, deps(c, pending(new FakeDb())));
    expect(r.status).toBe('ok');
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0].timeoutMs).toBe(EXTRACT_TIMEOUT_MS);
    expect(r.notes.some((n) => /timed out/.test(n))).toBe(false);
  });

  it('SWITCH ON: pending plus a timeout on the last scan row gives the longer limit and a note; still one call', async () => {
    const c = mockClient(fixtureScript('bids-gwinnett', 'same'));
    const r = await runLocalBidSource(GW, deps(c, pending(new FakeDb()), { env: { ...ON } }));
    expect(r.status).toBe('ok');
    expect(c.calls).toHaveLength(1); // the extraction only, never an extra call
    expect(c.calls[0].timeoutMs).toBe(EXTRACT_RETRY_TIMEOUT_MS);
    expect(r.notes.some((n) => /the last extraction timed out; this one may take up to 34 s/.test(n))).toBe(true);
  });

  it('SWITCH ON: the extraction can never run into the last 3 s (deadline = start + 37 s, the call limited to what is left)', async () => {
    const start = 1_000_000;
    let now = start;
    const c = mockClient(fixtureScript('bids-gwinnett', 'same'));
    const r = await runLocalBidSource(GW, deps(c, pending(new FakeDb()), { env: { ...ON }, clock: () => now }));
    expect(r.status).toBe('ok');
    expect(c.calls[0].deadlineMs).toBe(start + RETRY_BUDGET_MS);
    expect(c.calls[0].timeoutMs).toBe(EXTRACT_RETRY_TIMEOUT_MS);
    // 10 s of the budget are gone before the extraction starts: the call gets 27 s, so it still ends 3 s before the scan's 40 s.
    now = start;
    const late = mockClient(fixtureScript('bids-gwinnett', 'same'));
    let calls = 0;
    const r2 = await runLocalBidSource(GW, deps(late, pending(new FakeDb()), { env: { ...ON }, clock: () => (calls++ === 0 ? start : start + 10_000) }));
    expect(r2.status).toBe('ok');
    expect(late.calls[0].timeoutMs ?? 0).toBeLessThanOrEqual(RETRY_BUDGET_MS - 10_000);
  });

  it('SWITCH ON: pending after any other failure keeps the normal limit', async () => {
    const c = mockClient(fixtureScript('bids-gwinnett', 'same'));
    await runLocalBidSource(GW, deps(c, pending(new FakeDb(), 'error: bids-gwinnett: extract_failed (server_error 503)'), { env: { ...ON } }));
    expect(c.calls[0].timeoutMs).toBe(EXTRACT_TIMEOUT_MS);
  });

  it('SWITCH ON: only bids-gwinnett gets it (bids-rockdale keeps the normal limit)', async () => {
    const RK = localSourceById('bids-rockdale')!;
    const db = new FakeDb();
    db.rows.push({ id: 1, source: '_fc:bids-rockdale', started_at: '2026-11-28T10:00:00.000Z', finished_at: '2026-11-28T10:00:00.000Z', fetched: 1, inserted: 0, matched: 0, error: 'pending' });
    db.rows.push({ id: 2, source: 'bids-rockdale', started_at: '2026-11-28T10:00:00.000Z', finished_at: '2026-11-28T10:00:30.000Z', fetched: 0, inserted: 0, matched: 0, error: 'error: bids-rockdale: extract_failed (timeout 408)' });
    const c = mockClient(fixtureScript('bids-rockdale', 'same'));
    await runLocalBidSource(RK, deps(c, db, { env: { ...ON } }));
    expect(c.calls[0].timeoutMs).toBe(EXTRACT_TIMEOUT_MS);
  });

  it('a first run (no pending) keeps the normal limit with the switch on too', async () => {
    const c = mockClient(fixtureScript('bids-gwinnett', 'new'));
    await runLocalBidSource(GW, deps(c, new FakeDb(), { env: { ...ON } }));
    for (const call of c.calls) expect(call.timeoutMs ?? 0).toBeLessThanOrEqual(EXTRACT_TIMEOUT_MS);
  });

  it('SWITCH ON: a retry that times out again is recorded as pending, so tomorrow tries the same once more', async () => {
    const db = pending(new FakeDb());
    const c = mockClient({ remaining: 900, scrape: () => new FirecrawlError('timeout', 408, 'timeout', true, 1) });
    const r = await runLocalBidSource(GW, deps(c, db, { env: { ...ON } }));
    expect(r).toMatchObject({ status: 'error', reason: 'extract_failed' });
    expect(c.calls).toHaveLength(1);
    expect(db.inserts.at(-1)).toMatchObject({ error: 'pending' });
  });
});

describe('bids-dunwoody: a robots.txt stop is an error line, not a silent skip', () => {
  const DW = localSourceById('bids-dunwoody')!;
  const rep = (reason: string, status: PipelineReport['status'] = 'skipped'): PipelineReport => ({ source: DW.id, status, reason, calls: 0, creditsEstimated: 0, kept: [], rowsExtracted: 0, notes: [] } as unknown as PipelineReport);
  it('robots_disallowed and robots_unreachable start with "error:" and name the source and the reason', () => {
    expect(logLine(DW, rep('robots_disallowed'))).toBe('error: bids-dunwoody: robots_disallowed (the agency robots.txt disallows the page)');
    expect(logLine(DW, rep('robots_unreachable'))).toBe('error: bids-dunwoody: robots_unreachable (the agency robots.txt could not be read, so the page is not fetched)');
  });
  it('the other skips keep their plain line (a switch that is off is not an error)', () => {
    expect(logLine(DW, rep('flag_off'))).toMatch(/^bids-dunwoody: skipped, flag_off/);
    expect(logLine(DW, rep('local_flag_off'))).not.toMatch(/^error/);
  });
  it('through the pipeline: a disallowing robots.txt makes no Firecrawl call and an error line', async () => {
    const BOTH = { HOLLER_BIDS_ENABLED: '1', HOLLER_LOCAL_BIDS_ENABLED: '1', FIRECRAWL_API_KEY: 'fc-test-key-0000000000' };
    const c = mockClient(fixtureScript('bids-dunwoody', 'new'));
    const robots = vi.fn(async () => new Response('User-agent: *\nDisallow: /', { status: 200 })) as unknown as typeof fetch;
    const r = await runLocalBidSource(DW, { fetch: robots, env: BOTH, now: NOW_LIVE, log: () => undefined, db: null, makeClient: () => c.client });
    expect(c.calls).toHaveLength(0);
    expect(logLine(DW, r)).toMatch(/^error: bids-dunwoody: robots_disallowed/);
  });
});

describe('quiet probation sources say why they are quiet (a note, never a failure)', () => {
  function layerCtx(newest: number | 'none' | 'error') {
    const logs: string[] = [];
    const urls: string[] = [];
    const c: AdapterContext = {
      since: NOW, now: NOW, env: {}, log: (m) => logs.push(m),
      fetch: (async (u: unknown) => {
        const url = String(u);
        urls.push(url);
        if (url.includes('f=json') && !url.includes('/query')) return Response.json({ fields: expectedColumns({ platform: 'arcgis', ds: arc('arcgis-phoenix-permits') }).map((name) => ({ name, type: name === arc('arcgis-phoenix-permits').dateField ? 'esriFieldTypeDate' : 'esriFieldTypeString' })) });
        if (url.includes('returnGeometry=false') && url.includes('resultRecordCount=1')) {
          if (newest === 'error') return new Response('x', { status: 500 });
          return Response.json({ features: newest === 'none' ? [] : [{ attributes: { PERMIT_ISSUE_DATE: newest } }] });
        }
        return Response.json({ features: [] });
      }) as typeof fetch,
    };
    return { c, logs, urls };
  }
  it('an ArcGIS probation layer with no rows reads the newest date once and writes a note', async () => {
    const l = layerCtx(Date.parse('2026-09-30T00:00:00Z'));
    expect(await buildArcgisAdapter(arc('arcgis-phoenix-permits')).fetch(l.c)).toEqual([]);
    const note = l.logs.find((m) => /no rows in the last/.test(m))!;
    expect(note).toBe('probation note: arcgis-phoenix-permits: no rows in the last 14 days; the newest record in the layer is 2026-09-30');
    expect(isProbationNote(note)).toBe(true);
    expect(isRunNote(note)).toBe(true);
    expect(l.logs.some((m) => /^error/i.test(m))).toBe(false);
  });
  it('an empty layer and an unreadable answer have their own words', async () => {
    const a = layerCtx('none');
    await buildArcgisAdapter(arc('arcgis-phoenix-permits')).fetch(a.c);
    expect(a.logs.join(' ')).toContain('the layer holds no record');
    resetArcgisFieldCache();
    const b = layerCtx('error');
    await buildArcgisAdapter(arc('arcgis-phoenix-permits')).fetch(b.c);
    expect(b.logs.join(' ')).toContain('the newest record in the layer could not be read');
  });
  it('the note is only asked for when the window was empty: rows that came back cost no extra request', async () => {
    const urls: string[] = [];
    const ds = arc('arcgis-phoenix-permits');
    const fields = expectedColumns({ platform: 'arcgis', ds }).map((name) => ({ name, type: name === ds.dateField ? 'esriFieldTypeDate' : 'esriFieldTypeString' }));
    const c: AdapterContext = { since: NOW, now: NOW, env: {}, log: () => undefined, fetch: (async (u: unknown) => (urls.push(String(u)), String(u).includes('/query') ? Response.json({ features: [] }) : Response.json({ fields }))) as typeof fetch };
    await buildArcgisAdapter(ds).fetch(c);
    expect(urls.filter((u) => u.includes('resultRecordCount=1'))).toHaveLength(1); // the empty window asked once
  });
  it('quietNote words', () => {
    expect(quietNote('x', 14, 'dataset', '2026-11-26T08:00:00.000')).toBe('probation note: x: no rows in the last 14 days; the newest record in the dataset is 2026-11-26');
    expect(quietNote('x', 14, 'dataset', null)).toContain('could not be read');
    expect(quietNote('x', 14, 'dataset', 'none')).toContain('holds no record');
  });
  it('a verified (non-probation) Socrata dataset is left as it was: socrata-austin-inspections asks for nothing extra', async () => {
    const urls: string[] = [];
    const c: AdapterContext = { since: NOW, now: NOW, env: {}, log: () => undefined, fetch: (async (u: unknown) => (urls.push(String(u)), new Response('[]', { status: 200 }))) as typeof fetch };
    await buildSocrataAdapter(socrata('socrata-austin-inspections')).fetch(c);
    expect(urls).toHaveLength(1);
  });
});

describe('usaspending: HOLLER_USASPENDING_WINDOW_ENABLED widens the window, default off', () => {
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  const win = (b: ReturnType<typeof buildUsaSpendingBody>) => b.filters.time_period[0];
  it('the switch is off unless 1, true, on or yes', () => {
    for (const v of [undefined, '', '0', 'false', 'off', 'no', 'enabled', '2']) expect(usaspendingWindowEnabled(v), String(v)).toBe(false);
    for (const v of ['1', 'true', 'TRUE', 'on', 'Yes', ' 1 ']) expect(usaspendingWindowEnabled(v), v).toBe(true);
  });
  it('off: the request is exactly what it was (the window starts at the previous run)', () => {
    const w = win(buildUsaSpendingBody(day('2026-11-29'), day('2026-11-29'), false));
    expect(w).toEqual({ start_date: '2026-11-29', end_date: '2026-11-29', date_type: 'last_modified_date' });
    expect(buildUsaSpendingBody(day('2026-11-29'), day('2026-11-29'))).toEqual(buildUsaSpendingBody(day('2026-11-29'), day('2026-11-29'), false));
  });
  it('on: never fewer than three days, and a longer window is left alone', () => {
    expect(USASPENDING_MIN_WINDOW_DAYS).toBe(3);
    expect(win(buildUsaSpendingBody(day('2026-11-29'), day('2026-11-29'), true))).toMatchObject({ start_date: '2026-11-26', end_date: '2026-11-29' });
    expect(win(buildUsaSpendingBody(day('2026-11-20'), day('2026-11-29'), true)).start_date).toBe('2026-11-20');
    expect(win(buildUsaSpendingBody(day('2026-09-01'), day('2026-11-29'), true)).start_date).toBe('2026-10-30'); // the 30 day ceiling still holds
  });
  it('the switch is registered, so the build check and the env list know it', () => {
    expect(JSON.stringify(ENV_KEYS)).toContain('HOLLER_USASPENDING_WINDOW_ENABLED');
  });
});
