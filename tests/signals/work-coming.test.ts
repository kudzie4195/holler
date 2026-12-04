/**
 * Work Coming (Dec 2026): Chicago city contracts about to end (rsxa-ify5), on probation. Rows below are real rows read from the portal on
 * 2026-12-04 (columns trimmed to the ones the source asks for), plus one planted revision duplicate.
 */
import { describe, expect, it } from 'vitest';
import { WORK_COMING_SOCRATA_DATASETS, CHICAGO_WORK_CONTRACT_TYPES } from '@/lib/signals/adapters/work-coming-datasets';
import { SOCRATA_DATASETS } from '@/lib/signals/adapters/socrata-datasets';
import { buildSocrataQuery, parseSocrataReport, socrataSelectColumns } from '@/lib/signals/adapters/socrata';
import { ALL_ADAPTERS } from '@/lib/signals/registry';
import { PROBATION_SOURCE_IDS, isProbationSource } from '@/lib/signals/probation';
import { intentOf } from '@/lib/signals/intent';

const NOW = new Date('2026-12-04T15:00:00Z');
const ds = WORK_COMING_SOCRATA_DATASETS.find((d) => d.id === 'socrata-chicago-contracts-ending')!;

const ROWS = [
  { purchase_order_contract_number: '102390', end_date: '2026-12-07T00:00:00.000', department: 'CHICAGO DEPARTMENT OF AVIATION', purchase_order_description: '[SPEC 769425] AIRSIDE CONCRETE MAINTENANCE AND REPAIR AT OHARE AND MIDWAY INTERNATIONAL AIRPORTS' },
  // the same contract again, an older revision: one signal only
  { purchase_order_contract_number: '102390', end_date: '2026-12-07T00:00:00.000', department: 'CHICAGO DEPARTMENT OF AVIATION', purchase_order_description: '[SPEC 769425] AIRSIDE CONCRETE MAINTENANCE AND REPAIR AT OHARE AND MIDWAY INTERNATIONAL AIRPORTS' },
  // field-work type with no local trade in the words: dropped
  { purchase_order_contract_number: '74584', end_date: '2026-12-12T00:00:00.000', department: 'CHICAGO PUBLIC LIBRARY', purchase_order_description: 'ARMORED CAR SERVICES FOR CHICAGO PUBLIC LIBRARY' },
];

describe('Work Coming: Chicago contracts ending', () => {
  it('is registered, on probation, and never reaches members', () => {
    expect(SOCRATA_DATASETS).toContain(ds);
    const a = ALL_ADAPTERS.find((x) => x.id === ds.id);
    expect(a?.probation).toBe(true);
    expect(PROBATION_SOURCE_IDS.has(ds.id)).toBe(true);
    expect(isProbationSource(ds.id)).toBe(true);
  });

  it('asks for contracts ending in the next 270 days, field-work types only, soonest first', () => {
    const q = buildSocrataQuery(ds, NOW);
    const where = q.get('$where')!;
    expect(where).toContain("end_date > '2026-12-04T");
    expect(where).toContain("end_date <= '2027-08-31T");
    for (const t of CHICAGO_WORK_CONTRACT_TYPES) expect(where).toContain(`'${t}'`);
    expect(where).not.toMatch(/DELEGATE AGENCY|COMPTROLLER-OTHER|ARCH\/ENGINEERING/);
    expect(q.get('$order')).toBe('end_date ASC');
  });

  it('never asks for the vendor, its address or the award', () => {
    const cols = socrataSelectColumns(ds);
    expect(cols.sort()).toEqual(['department', 'end_date', 'purchase_order_contract_number', 'purchase_order_description']);
  });

  it('one signal per contract, tagged by its description, dated by its end, placed at the city centre (approx)', () => {
    const r = parseSocrataReport(ROWS, ds, { now: NOW });
    expect(r.items).toHaveLength(1);
    const s = r.items[0];
    expect(s.externalId).toBe('102390');
    expect(s.kind).toBe('contract');
    expect(s.data?.subtype).toBe('contract-expiry');
    expect(s.categories).toContain('concrete-paving');
    expect(s.title).toMatch(/^Chicago city contract ending: /);
    expect(s.summary ?? '').toContain('CHICAGO DEPARTMENT OF AVIATION');
    expect(s.occurredAt.slice(0, 10)).toBe('2026-12-07');
    expect(s.expiresAt?.slice(0, 10)).toBe('2026-12-07');
    expect(s.data?.approxLocation).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/ROSSI|vendor/i);
  });

  it('reads as money about to be spent', () => {
    expect(intentOf({ kind: 'contract', subtype: 'contract-expiry', source: ds.id })).toBe('spending');
  });
});
