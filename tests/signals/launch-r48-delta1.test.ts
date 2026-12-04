// Round 48 review, Delta 1 (gates/r48/review/REVIEW.md "Delta 1"): D1-2 Chicago revision reads, D1-3 Arlington path choice and cache,
// D1-4 SLA trade names, D1-5 scoped Spanish words. D1-1 (refusal words, fence) is in launch-r48-review.test.ts FAIRFAX_ADVERSARIAL_TYPES.
import { describe, expect, it } from 'vitest';
import { adapters as contractAdapters, buildChicagoContractsQuery, CHI_LIMIT, mapLimit, REVISION_BATCH, REVISION_LIMIT, REVISION_PARALLEL } from '@/lib/signals/adapters/contracts-ending';
import { ARLINGTONVA_MORE } from '@/lib/signals/adapters/odata-arlingtonva-more-config';
import { adapters as arlMore, findEndpoint, resetArlingtonPathCache } from '@/lib/signals/adapters/odata-arlingtonva-more';
import { cleanDbaTradeName } from '@/lib/contacts/dba-name';
import { localizeTitle } from '@/lib/signals/title-i18n';
import type { AdapterContext } from '@/lib/signals/types';

const NOW = new Date('2026-12-04T15:00:00Z');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function ctx(doFetch: typeof fetch): { c: AdapterContext; logs: string[] } {
  const logs: string[] = [];
  return { c: { since: new Date(NOW.getTime() - 86_400_000), now: NOW, fetch: doFetch, env: {}, log: (m) => logs.push(m) }, logs };
}

// ---- D1-2 ----------------------------------------------------------------------------------------------------------------------------

describe('D1-2: Chicago revision reads fit the budget and fail closed on a cut answer', () => {
  const chi = contractAdapters.find((a) => a.id === 'contracts-chicago-ending')!;
  const rev = (no: string, r: string, end: string) => ({ purchase_order_contract_number: no, revision_number: r, purchase_order_description: 'JANITORIAL SERVICES', vendor_name: 'CLEAN CO INC', start_date: '2024-01-01T00:00:00.000', end_date: `${end}T00:00:00.000` });
  const isRevQuery = (u: string) => (new URL(u).searchParams.get('$where') ?? '').startsWith('purchase_order_contract_number in');
  const idsOf = (u: string) => [...(new URL(u).searchParams.get('$where') ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);

  it('the window is capped so at most three revision batches are needed, read at most three at a time', async () => {
    expect(buildChicagoContractsQuery(NOW).get('$limit')).toBe(String(CHI_LIMIT));
    expect(Math.ceil(CHI_LIMIT / REVISION_BATCH)).toBeLessThanOrEqual(REVISION_PARALLEL);
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
  });

  it('a full window of contracts is read back in parallel batches, every contract once', async () => {
    const window = Array.from({ length: CHI_LIMIT }, (_, i) => rev(String(1000 + i), '0', '2027-03-01'));
    const revUrls: string[] = [];
    let inFlight = 0;
    let peak = 0;
    const f = (async (u: string) => {
      if (!isRevQuery(String(u))) return json(window);
      revUrls.push(String(u));
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return json(idsOf(String(u)).map((id) => rev(id, '0', '2027-03-01')));
    }) as unknown as typeof fetch;
    const { c, logs } = ctx(f);
    const items = await chi.fetch(c);
    expect(revUrls).toHaveLength(Math.ceil(CHI_LIMIT / REVISION_BATCH));
    expect(peak).toBeLessThanOrEqual(REVISION_PARALLEL);
    expect(items).toHaveLength(CHI_LIMIT);
    expect(logs.filter((l) => l.startsWith('error'))).toEqual([]);
  });

  it('a revision answer that hits its limit drops its last contract (never a stale end date)', async () => {
    // Contract 1 has REVISION_LIMIT - 1 revisions ending in the window; contract 2's first revision fills the answer and its later
    // revision (which moved the end date out of the window) was cut off.
    const filler = Array.from({ length: REVISION_LIMIT - 1 }, (_, i) => rev('1', String(i), '2027-03-01'));
    const f = (async (u: string) => (isRevQuery(String(u)) ? json([...filler, rev('2', '0', '2027-03-01')]) : json([rev('1', '0', '2027-03-01'), rev('2', '0', '2027-03-01')]))) as unknown as typeof fetch;
    const { c, logs } = ctx(f);
    const items = await chi.fetch(c);
    expect(items.map((i) => i.externalId)).toEqual(['1']);
    expect(logs.join('\n')).toMatch(/hit 5000 rows; the last contract of each was left out/);
  });

  it('a contract missing from the revision answer, or a window with no readable number, makes no card', async () => {
    const f = (async (u: string) => (isRevQuery(String(u)) ? json([rev('5', '0', '2027-03-01')]) : json([rev('5', '0', '2027-03-01'), rev('6', '0', '2027-03-01')]))) as unknown as typeof fetch;
    expect((await chi.fetch(ctx(f).c)).map((i) => i.externalId)).toEqual(['5']);
    const urls: string[] = [];
    const g = (async (u: string) => {
      urls.push(String(u));
      return json([rev("x'; drop", '0', '2027-03-01')]);
    }) as unknown as typeof fetch;
    expect(await chi.fetch(ctx(g).c)).toEqual([]);
    expect(urls).toHaveLength(1);
  });
});

// ---- D1-3 ----------------------------------------------------------------------------------------------------------------------------

describe('D1-3: the Arlington path is the first with readable rows, and only such a path is remembered', () => {
  const GOOD = { value: [{ noticeNbr: 'SW-1', issuedDate: '2026-12-01T00:00:00' }] };
  const WRONG = { value: [{ somethingElse: 1, otherDate: '2026-12-01' }] };
  const EMPTY = { value: [] };
  function plan(p: Record<string, unknown>, urls: string[] = []) {
    return (async (u: string) => {
      urls.push(String(u));
      const path = new URL(String(u)).pathname;
      return path in p ? json(p[path]) : new Response('', { status: 404 });
    }) as unknown as typeof fetch;
  }

  it('a first candidate with other columns loses to a later one with the expected columns', async () => {
    resetArlingtonPathCache();
    const found = await findEndpoint(ctx(plan({ '/api/Permit/StopWorkOrder': WRONG, '/api/Permit/StopWorkOrderUnsafeBuildingNotice': GOOD })).c, ARLINGTONVA_MORE.stopWork, 300);
    expect('base' in found && found.base).toMatch(/StopWorkOrderUnsafeBuildingNotice$/);
    // Remembered: the next run asks only that path.
    const urls: string[] = [];
    await findEndpoint(ctx(plan({ '/api/Permit/StopWorkOrderUnsafeBuildingNotice': GOOD }, urls)).c, ARLINGTONVA_MORE.stopWork, 300);
    expect(urls).toHaveLength(1);
    resetArlingtonPathCache();
  });

  it('an empty answer is a quiet window, never remembered; only wrong columns is a mismatch naming why', async () => {
    resetArlingtonPathCache();
    const found = await findEndpoint(ctx(plan({ '/api/Permit/StopWorkOrder': EMPTY })).c, ARLINGTONVA_MORE.stopWork, 300);
    expect(found).toEqual({ base: 'https://datahub-v2.arlingtonva.us/api/Permit/StopWorkOrder', first: null });
    const urls: string[] = [];
    await findEndpoint(ctx(plan({}, urls)).c, ARLINGTONVA_MORE.stopWork, 300);
    expect(urls).toHaveLength(3);
    const wrong = await findEndpoint(ctx(plan({ '/api/Permit/StopWorkOrder': WRONG })).c, ARLINGTONVA_MORE.stopWork, 300);
    expect('tried' in wrong && wrong.tried[0]).toBe('/api/Permit/StopWorkOrder (rows without the expected id and date columns)');
  });

  it('a schema mismatch on the remembered path forgets it', async () => {
    resetArlingtonPathCache();
    await findEndpoint(ctx(plan({ '/api/Permit/StopWorkOrder': GOOD })).c, ARLINGTONVA_MORE.stopWork, 300);
    // The window query answers rows with no readable id or date: a mismatch, and the path is forgotten.
    const f = (async (u: string) => (new URL(String(u)).searchParams.has('$filter') ? json({ value: [{ noticeNbr: '', issuedDate: 'not a date' }] }) : json(GOOD))) as unknown as typeof fetch;
    const { c, logs } = ctx(f);
    expect(await arlMore[0].fetch(c)).toEqual([]);
    expect(logs.join('\n')).toMatch(/schema mismatch/);
    const urls: string[] = [];
    await findEndpoint(ctx(plan({}, urls)).c, ARLINGTONVA_MORE.stopWork, 300);
    expect(urls).toHaveLength(3);
    resetArlingtonPathCache();
  });
});

// ---- D1-4 ----------------------------------------------------------------------------------------------------------------------------

describe('D1-4: a DBA is a trade name unless it reads as a person', () => {
  it('keeps venue names and refuses person names', () => {
    for (const n of ['BAYOU GRILL', 'THE BROOKLYN TAVERN', "JOE'S PIZZA", 'GOLDEN DRAGON RESTAURANT', 'EAST SIDE BAR & GRILL', "MARIA'S CAFE"]) expect(cleanDbaTradeName(n), n).toBe(n);
    for (const n of ['JOHN SMITH', 'MARIA GARCIA', 'SMITH, JOHN', 'Kim Nguyen', 'JOSE GARCIA', 'MARIA DEL CARMEN LOPEZ', 'JOHN A SMITH', 'MARIA GARCIA PIZZA', 'JOHN SMITH BAR', 'N/A', 'TBD', 'BAR 212-555-0100']) expect(cleanDbaTradeName(n), n).toBeNull();
    expect(cleanDbaTradeName("SMITH'S TAVERN", { otherNames: ['JOHN SMITH'] })).toBeNull();
    expect(cleanDbaTradeName("SMITH'S TAVERN", { otherNames: ['SMITH HOSPITALITY LLC'] })).toBe("SMITH'S TAVERN");
  });
});

// ---- D1-5 ----------------------------------------------------------------------------------------------------------------------------

describe('D1-5: the inspection finding words are Spanish only in the three NYC inspection titles', () => {
  it('scoped', () => {
    expect(localizeTitle('Elevator inspection in New York City: defects found', 'es')).toBe('Inspección de ascensor en New York City: se encontraron defectos');
    expect(localizeTitle('Façade inspection in New York City: unsafe', 'es')).toBe('Inspección de fachada en New York City: estado inseguro');
    expect(localizeTitle('Code violation in Chicago: unsafe', 'es')).not.toContain('estado inseguro');
    expect(localizeTitle('311 request in Chicago: defects found', 'es')).not.toContain('se encontraron defectos');
  });
});
