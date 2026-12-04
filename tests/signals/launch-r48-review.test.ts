// Round 48 review fixes (gates/r48/review/REVIEW.md): one test per finding, with the reviewer's adversarial inputs.
import { afterEach, describe, expect, it } from 'vitest';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { missingEnvFor } from '@/lib/signals/run';
import { SOURCE_DEFAULTS } from '@/lib/signals/lead-rules';
import { SOCRATA_DATASETS } from '@/lib/signals/adapters/socrata-datasets';
import { isBuildingPermitType } from '@/lib/signals/building-permit-type';
import { isFairfaxBuilding, parseFairfaxCsv, FAIRFAX_SOURCE } from '@/lib/signals/fairfax-upload';
import { FAIRFAX_ERROR_TEXT } from '@/lib/signals/fairfax-upload-text';
import { buildFairfaxUploadAdapter } from '@/lib/signals/adapters/upload-fairfax';
import { adapters as contractAdapters, contractRecords } from '@/lib/signals/adapters/contracts-ending';
import { CHICAGO_CONTRACTS_DS } from '@/lib/signals/adapters/contracts-ending-config';
import { hasApproxLocation, hasApproxReach, approxLocationNote } from '@/lib/signals/approx-location';
import { buildPgMomentumAdapter, pgRowsToBlock } from '@/lib/signals/adapters/pgcounty-momentum';
import { resetArcgisFieldCache } from '@/lib/signals/adapters/arcgis';
import { VOLUME_ONLY_SOURCES, NYC_BOILERS } from '@/lib/signals/adapters/r48-socrata-datasets';
import { sourceLabelLang } from '@/lib/signals/source-label-i18n';
import { FakeDb } from '../ops/fakedb';
import type { AdapterContext } from '@/lib/signals/types';
import type { Db } from '@/lib/signals/store';

const NOW = new Date('2026-12-04T15:00:00Z');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function ctx(doFetch: typeof fetch, extra: Partial<AdapterContext> = {}): { c: AdapterContext; logs: string[] } {
  const logs: string[] = [];
  return { c: { since: new Date(NOW.getTime() - 86_400_000), now: NOW, fetch: doFetch, env: {}, log: (m) => logs.push(m), ...extra }, logs };
}

// ---- P1: Fairfax building permit allow-list --------------------------------------------------------------------------------------------

/** The reviewer's adversarial record types (logs/adversarial.json fairfax_types) and what each must be. */
export const FAIRFAX_ADVERSARIAL_TYPES: Record<string, boolean> = {
  'Residential Property Maintenance Complaint': false,
  'Residential Use Permit': false,
  'Home Occupation Residential': false,
  'Commercial Code Compliance Complaint': false,
  'Residential Short Term Lodging': false,
  'Residential Accessory Living Unit': false,
  'Commercial Health Inspection': false,
  'Fire Marshal Inspection Commercial': false,
  'Commercial Alcohol Permit': false,
  'Residential Noise Complaint': false,
  'Building Code Violation': false,
  'Commercial Sign': false,
  'Grading Residential': false,
  'Residential Use and Occupancy': false,
  'Residential': false,
  'Commercial': false,
  '': false,
  'Residential Electrical': true,
  'Residential Building Permit': true,
  'Residential Demolition': true,
  'Commercial Alteration': true,
  'Residential Addition': true,
  'New Construction Single Family': true,
  'Residential Mechanical': true,
  'Commercial Plumbing': true,
  'Roofing Permit': true,
  'Fence Permit': false,
  'Residential Fence': false,
  'Residential Building - Fence': false,
  'Fence and Deck Permit': false,
  // Review D1-1 (the reviewer's strings): enforcement orders, sales and places that should not be pinpointed stay at block level.
  'Repair Notice': false,
  'Repair - Unsafe Structure Order': false,
  'Garage Sale Permit': false,
  'Building - Shelter': false,
  'Building - Group Home': false,
  'Residential Building - Home Child Care': false,
  'Residential Remodel - Home Daycare': false,
  'Building - Boarding House': false,
  'Mechanical - Rooming House': false,
  'Residential Building Permit - Accessory Dwelling Unit use': false,
  'Home Improvement': false,
  'Deck/Porch': true,
  'Electrical - Solar': true,
  'Deck': true,
  'Swimming Pool': true,
};

describe('P1: only a building permit keeps an exact address (Fairfax upload)', () => {
  it('the allow-list says yes only to building or trade work', () => {
    for (const [type, want] of Object.entries(FAIRFAX_ADVERSARIAL_TYPES)) {
      expect(isBuildingPermitType(type), type).toBe(want);
      expect(isFairfaxBuilding(type), type).toBe(want);
    }
  });

  it('no record of a non-building type stores its street, in the summary or as a site', () => {
    const hdr = 'Date,Record Number,Record Type,Description,Address,Status,Contractor';
    const types = Object.keys(FAIRFAX_ADVERSARIAL_TYPES).filter(Boolean);
    const rows = types.map((t, i) => `11/26/2026,R-${i},${t},Replace furnace and roof and electrical panel,"${4512 + i} ELM ST, ANNANDALE VA 22003",Issued,`);
    const r = parseFairfaxCsv([hdr, ...rows].join('\n'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const it of r.items) {
      const i = Number(it.externalId.slice(2));
      const type = types[i];
      const exact = `${4512 + i} ELM ST`;
      if (FAIRFAX_ADVERSARIAL_TYPES[type]) {
        expect(it.contacts?.find((c) => c.role === 'site')?.address, type).toBe(exact);
      } else {
        expect(JSON.stringify(it), type).not.toContain(exact);
        expect(it.contacts?.some((c) => c.role === 'site') ?? false, type).toBe(false);
        expect(it.summary ?? '', type).not.toContain(String(4512 + i));
      }
    }
    // At least one non-building type got through as a block-level record (so the check above ran on something).
    expect(r.items.some((it) => !FAIRFAX_ADVERSARIAL_TYPES[types[Number(it.externalId.slice(2))]])).toBe(true);
  });
});

// ---- Fairfax parsing ----------------------------------------------------------------------------------------------------------------------

describe('Fairfax parsing (review P2)', () => {
  const HDR = 'Record Number,Date,Record Type,Address,Description,Contractor';
  it('one record per permit number, whatever its case', () => {
    const r = parseFairfaxCsv(`${HDR}\nBLD-1,11/26/2026,Residential Mechanical,"1 A ST, X VA 22003",furnace,\nbld-1,11/26/2026,Residential Mechanical,"1 A ST, X VA 22003",furnace,\n BLD-1 ,11/26/2026,Residential Mechanical,"1 A ST, X VA 22003",furnace,`);
    expect(r.ok && r.items.map((i) => i.externalId)).toEqual(['BLD-1']);
    expect(r.ok && r.duplicates).toBe(2);
  });

  it('a quoted cell that never closes is a clear refusal, not silently lost rows', () => {
    const r = parseFairfaxCsv(`${HDR}\nR-1,11/26/2026,Residential Mechanical,"1 A ST, X VA 22003",furnace,\n"unterminated,11/26/2026,x,y,z,\nR-2,11/26/2026,Residential Mechanical,"2 A ST, X VA 22003",furnace,`);
    expect(r).toEqual({ ok: false, error: 'bad_quotes' });
    expect(parseFairfaxCsv(`${HDR}\nR-1,11/26/2026,Residential Mechanical,"1 A ST, X VA 22003","furnace`)).toEqual({ ok: false, error: 'bad_quotes' });
    expect(FAIRFAX_ERROR_TEXT.bad_quotes).toMatch(/never closes/);
    // Quotes that close, with "" inside, are fine.
    expect(parseFairfaxCsv(`${HDR}\nR-1,11/26/2026,Residential Mechanical,"1 A ST, X VA 22003","new ""high"" furnace",`).ok).toBe(true);
  });

  it('CSV injection: a formula permit number is refused; = + - @ are stripped from every stored cell', () => {
    const r = parseFairfaxCsv([
      'Date,Record Number,Record Type,Description,Address,Status,Contractor',
      '11/26/2026,R-1,Residential Mechanical,"=HYPERLINK(""http://evil.example"",""x"") furnace","=1 ELM ST, X VA 22003",Issued,=COOL AIR LLC',
      '11/26/2026,R-2,Residential Mechanical,+SUM(A1) furnace,"@12 OAK RD, VIENNA VA 22180",Issued,-HEAT PRO LLC',
      '11/26/2026,=R-3,Residential Mechanical,furnace,"14 OAK RD, VIENNA VA 22180",Issued,COOL AIR LLC',
      '11/26/2026,@R-4,Residential Mechanical,furnace,"15 OAK RD, VIENNA VA 22180",Issued,',
    ].join('\n'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.formulaIds).toBe(2);
    expect(r.items.map((i) => i.externalId).sort()).toEqual(['R-1', 'R-2']);
    const text = JSON.stringify(r.items);
    expect(text).not.toMatch(/"[=+\-@]/);
    expect(r.items.find((i) => i.externalId === 'R-2')!.summary ?? '').toContain('12 OAK RD');
  });

  it('the scan reads back a whole 5,000 row upload (paged), not only the first 1,000', async () => {
    const at = new Date(NOW.getTime() - 3600_000).toISOString();
    const rows = Array.from({ length: 2500 }, (_, i) => ({ source: FAIRFAX_SOURCE, external_id: `P-${i}`, fetched_at: at, row: { source: FAIRFAX_SOURCE, externalId: `P-${i}`, kind: 'permit', title: 't', categories: ['hvac'], severity: 1, occurredAt: at } }));
    const db = new FakeDb({ holler_source_samples: rows });
    const { c } = ctx((async () => { throw new Error('no network'); }) as unknown as typeof fetch, { db: db as unknown as Db });
    const back = await buildFairfaxUploadAdapter().fetch(c);
    expect(back).toHaveLength(2500);
    expect(new Set(back.map((b) => b.externalId)).size).toBe(2500);
  });
});

// ---- Chicago contracts: highest revision first ------------------------------------------------------------------------------------------

describe('Chicago contracts (review P2): the highest revision decides before the window', () => {
  const chi = contractAdapters.find((a) => a.id === 'contracts-chicago-ending')!;
  const rev = (no: string, r: string, end: string) => ({ purchase_order_contract_number: no, revision_number: r, purchase_order_description: 'JANITORIAL SERVICES', vendor_name: 'CLEAN CO INC', start_date: '2024-01-01T00:00:00.000', end_date: `${end}T00:00:00.000` });

  function portal(windowRows: unknown[], allRows: unknown[]) {
    const urls: string[] = [];
    const f = (async (u: string) => {
      urls.push(String(u));
      const w = new URL(String(u)).searchParams.get('$where') ?? '';
      return json(w.startsWith('purchase_order_contract_number in') ? allRows : windowRows);
    }) as unknown as typeof fetch;
    return { f, urls };
  }

  it('a revision that moved the end date out of the window makes no card', async () => {
    const p = portal([rev('7', '0', '2027-02-01')], [rev('7', '0', '2027-02-01'), rev('7', '2', '2028-02-01')]);
    const { c, logs } = ctx(p.f);
    expect(await chi.fetch(c)).toEqual([]);
    expect(p.urls).toHaveLength(2);
    expect(new URL(p.urls[1]).searchParams.get('$where')).toBe("purchase_order_contract_number in ('7')");
    expect(logs.filter((l) => l.startsWith('error'))).toEqual([]);
  });

  it('the latest revision inside the window gives the card, with its own end date', async () => {
    const p = portal([rev('8', '0', '2027-02-01')], [rev('8', '0', '2027-02-01'), rev('8', '1', '2027-04-30')]);
    const items = await chi.fetch(ctx(p.f).c);
    expect(items.map((i) => i.summary)).toEqual(['contract ends 2027-04-30 | the work usually goes back out to bid | vendor: CLEAN CO INC']);
  });

  it('when the revisions cannot be read nothing is kept (never a stale date)', async () => {
    const f = (async (u: string) => (new URL(String(u)).searchParams.get('$where') ?? '').startsWith('purchase_order_contract_number in') ? new Response('', { status: 500 }) : json([rev('9', '0', '2027-02-01')])) as unknown as typeof fetch;
    const { c, logs } = ctx(f);
    expect(await chi.fetch(c)).toEqual([]);
    expect(logs.join('\n')).toMatch(/revisions of the contracts found could not be read/);
  });
});

// ---- Contract cards: reach and date ------------------------------------------------------------------------------------------------------

describe('contract cards (review P2): city-bid reach, the read day as the card date, no start date kept', () => {
  it('dates and reach', () => {
    const r = contractRecords([{ id: 'N1', description: 'SNOW REMOVAL SERVICES', vendor: 'X INC', start: null, end: '2027-05-01' }], { ...CHICAGO_CONTRACTS_DS, recordUrl: (id) => id }, NOW);
    expect(r.items).toHaveLength(1);
    const it0 = r.items[0];
    expect(it0.occurredAt).toBe(NOW.toISOString());
    expect(it0.expiresAt).toBe('2027-05-01T23:59:59.000Z');
    expect(it0.data).toMatchObject({ endsOn: '2027-05-01', loc: 'approx' });
    const stored = { source: it0.source, data: it0.data as { loc?: unknown } };
    expect(hasApproxReach(stored)).toBe(true);
    expect(hasApproxLocation(stored)).toBe(true);
    expect(approxLocationNote({ source: it0.source, city: 'Chicago' }, 'en')).toBe('City contract in Chicago. A contract names the city as the buyer, not a job site, so no distance is shown.');
    expect(approxLocationNote({ source: it0.source, city: 'Chicago' }, 'es')).toMatch(/^Contrato de la ciudad en Chicago\./);
  });
});

// ---- Prince George's: never both, building-type exact address ------------------------------------------------------------------------

describe("Prince George's (review P2)", () => {
  const pgSocrata = SOCRATA_DATASETS.find((d) => d.id === 'socrata-pgcounty-permits')!;
  afterEach(() => {
    pgSocrata.verified = false;
  });

  it('Momentum does not run while the old Socrata set is enabled (one permit, one card)', () => {
    const m = buildPgMomentumAdapter();
    expect(missingEnvFor(m, { HOLLER_PG_MOMENTUM_ENABLED: '1' }).some((k) => k.startsWith('socrata-pgcounty-permits disabled'))).toBe(false);
    pgSocrata.verified = true;
    expect(missingEnvFor(m, { HOLLER_PG_MOMENTUM_ENABLED: '1' }).some((k) => k.startsWith('socrata-pgcounty-permits disabled'))).toBe(true);
  });

  it('exact address only for a building permit type; everything else at block level with a rounded point', () => {
    const body = { features: [
      { attributes: { Permit_Type: 'Residential Mechanical', Address: '4512 Elm St' }, geometry: { x: -76.912345, y: 38.912345 } },
      { attributes: { Permit_Type: 'Use and Occupancy', Address: '4518 Elm St' }, geometry: { x: -76.912345, y: 38.912345 } },
      { attributes: { Permit_Type: 'Grading', Address: '4520 Elm St' }, geometry: { x: -76.912345, y: 38.912345 } },
    ] };
    const out = pgRowsToBlock(body, ['Address'], ['Permit_Type']) as typeof body;
    expect(out.features.map((f) => f.attributes.Address)).toEqual(['4512 Elm St', '4500 block of Elm St', '4500 block of Elm St']);
    expect(out.features[0].geometry.y).toBe(38.912345);
    expect(out.features[1].geometry.y).toBe(38.912);
    // No type column at all: every row at block level.
    const none = pgRowsToBlock(body, ['Address'], []) as typeof body;
    expect(none.features.every((f) => /block of/.test(f.attributes.Address))).toBe(true);
  });

  it('through the adapter: a building permit prints its street, a use permit only its block', async () => {
    resetArcgisFieldCache();
    const LAYER = { fields: [
      { name: 'Permit_Number', type: 'esriFieldTypeString' }, { name: 'Issue_Date', type: 'esriFieldTypeDate' },
      { name: 'Permit_Type', type: 'esriFieldTypeString' }, { name: 'Work_Description', type: 'esriFieldTypeString' }, { name: 'Address', type: 'esriFieldTypeString' },
    ] };
    const at = Date.parse('2026-12-02T15:00:00Z');
    const f = (async (u: string) => String(u).endsWith('?f=json') ? json(LAYER) : json({ features: [
      { attributes: { Permit_Number: 'B-1', Issue_Date: at, Permit_Type: 'Residential Mechanical', Work_Description: 'Replace furnace', Address: '4512 Elm St' }, geometry: { x: -76.9, y: 38.9 } },
      { attributes: { Permit_Type: 'Residential Use and Occupancy Mechanical', Permit_Number: 'U-2', Issue_Date: at, Work_Description: 'Replace furnace', Address: '4518 Elm St' }, geometry: { x: -76.9, y: 38.9 } },
    ] })) as unknown as typeof fetch;
    const items = await buildPgMomentumAdapter().fetch(ctx(f).c);
    const b = items.find((i) => i.externalId === 'B-1')!;
    expect(b.summary ?? '').toContain('4512 Elm St');
    const u = items.find((i) => i.externalId === 'U-2');
    if (u) expect(JSON.stringify(u)).not.toContain('4518');
  });
});

// ---- NYC boilers: volume count only -------------------------------------------------------------------------------------------------------

describe('NYC boilers (review P2): a volume count only, never promotable while placed at the borough centre', () => {
  it('stays on probation with no label, and the owner overview says do not promote', () => {
    expect(VOLUME_ONLY_SOURCES[NYC_BOILERS.id]).toMatch(/volume count only/);
    for (const id of Object.keys(VOLUME_ONLY_SOURCES)) {
      expect(ALL_ADAPTERS.find((a) => a.id === id)?.probation, id).toBe(true);
      expect(SOURCE_DEFAULTS[id], id).toBeUndefined();
    }
  });

  it('any feed placed only by a place column prefix with no address is volume-only and on probation', () => {
    for (const d of SOCRATA_DATASETS.filter((x) => x.placeByField?.chars && !(x.addressFields ?? []).length && !x.latField && !x.locationField)) {
      expect(VOLUME_ONLY_SOURCES[d.id], d.id).toBeTruthy();
      expect(d.probation, d.id).toBe(true);
    }
  });
});

// ---- Copy ------------------------------------------------------------------------------------------------------------------------------------

describe('copy (review P2)', () => {
  it('the Fairfax label means the same in EN and ES', () => {
    expect(sourceLabelLang('upload-fairfax-permits', 'en')).toBe('Fairfax County permit portal: weekly permit export');
    expect(sourceLabelLang('upload-fairfax-permits', 'es')).toBe('Portal de permisos del Condado de Fairfax: exportación semanal de permisos');
  });
});
