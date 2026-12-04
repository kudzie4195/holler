import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import type { ArcgisDataset } from './arcgis-datasets';
import { buildArcgisAdapter, fieldReadWhy, layerFields } from './arcgis';
import { SOCRATA_DATASETS } from './socrata-datasets';
import { R48_FLAGS, r48Reader } from '@/lib/signals/r48-switches';
import { isBuildingPermitType } from '@/lib/signals/building-permit-type';
import { blockAddress, strictSiteAddress } from './socrata';
import { PG_MOMENTUM_DS, PG_MOMENTUM_LAYER, PG_MOMENTUM_SOURCE, PG_SOCRATA_SOURCE } from './pgcounty-momentum-config';

/**
 * Round 48: Prince George's County, MD building permits from the county's DPIE "Momentum" permit system, as the planning department's GIS
 * publishes them (PG_MOMENTUM_LAYER, an ArcGIS MapServer layer). ON PROBATION and fetched only while HOLLER_PG_MOMENTUM_ENABLED is on.
 *
 * Why this layer, and the Socrata set (socrata-pgcounty-permits, data.princegeorgescountymd.gov weik-ttee): the Socrata set has been
 * DISABLED since round 2 (verified: false): its newest permit_issuance_date was 2026-09-25 with rowsUpdatedAt 2026-10-01, so a 7 day window
 * returns nothing. It is not registered, so it has no health row and no sample (checked read-only on 2026-12-04: holler_source_health and
 * holler_source_samples hold nothing for it). Momentum is the county's system of record since its 2024 move, so the layer is the one to
 * read. Recommendation: keep ONE, this layer; leave the Socrata entry disabled. To make a double card impossible, this adapter does not run
 * while the Socrata entry is enabled (extraFlags), and the Socrata entry's note says so.
 *
 * Columns: NOT read (the shell cannot reach the host, no WebFetch). The layer's own field list is read first on every run (6 hour cache)
 * and the id, date and text columns are picked from the candidate names below (case-insensitive). No id or no date column is a
 * "schema mismatch" naming the columns the layer has, so the first run tells the owner the real names. Candidates are [A].
 *
 * PRIVACY: an owner, applicant or agent column is never a candidate, so never asked for. A contractor column is read as a business only
 * (the shared contact rules drop a person-like name). Review P2: the address is exact (through the shared site-address rule: house number
 * and street only, else nothing) ONLY for a row whose permit type is a building permit (building-permit-type.ts, the same allow-list as the
 * Fairfax upload); any other row (grading, use and occupancy, signs, ...) is cut to its block, and its point rounded to about 100 m, before
 * the shared parser reads it (pgRowsToBlock). A layer with no type column keeps every row at block level.
 */

export const PG_ID_CANDIDATES = ['PERMIT_NUMBER', 'PERMITNUMBER', 'PERMIT_NO', 'PERMIT_ID', 'PERMIT_CASE_ID', 'CASE_NUMBER', 'RECORD_NUMBER', 'RECORD_ID'];
export const PG_DATE_CANDIDATES = ['ISSUE_DATE', 'ISSUED_DATE', 'ISSUEDATE', 'ISSUEDDATE', 'PERMIT_ISSUANCE_DATE', 'ISSUANCE_DATE', 'DATE_ISSUED'];
/** The type columns the building-permit rule reads (never the free description, which can name an inspection or a use). */
export const PG_TYPE_CANDIDATES = ['PERMIT_TYPE', 'PERMITTYPE', 'PERMIT_SUBTYPE', 'PERMIT_CATEGORY', 'WORK_TYPE', 'WORKTYPE'];
export const PG_TEXT_CANDIDATES = ['PERMIT_TYPE', 'PERMITTYPE', 'PERMIT_SUBTYPE', 'PERMIT_CATEGORY', 'WORK_TYPE', 'WORKTYPE', 'WORK_DESCRIPTION', 'DESCRIPTION', 'CASE_NAME', 'USE_TYPE'];
export const PG_ADDRESS_CANDIDATES = ['ADDRESS', 'FULL_ADDRESS', 'SITE_ADDRESS', 'STREET_ADDRESS', 'PROPERTY_ADDRESS'];
export const PG_STATUS_CANDIDATES = ['STATUS', 'PERMIT_STATUS'];
export const PG_VALUE_CANDIDATES = ['ESTIMATED_COST', 'EXPECTED_CONSTRUCTION_COST', 'CONSTRUCTION_COST', 'VALUATION', 'JOB_VALUE'];
export const PG_ZIP_CANDIDATES = ['ZIP', 'ZIP_CODE', 'ZIPCODE'];
export const PG_CONTRACTOR_CANDIDATES = ['CONTRACTOR', 'CONTRACTOR_NAME', 'CONTRACTOR_BUSINESS_NAME'];

/** The config before the layer is read: the first candidate of each list (used for the probe, the label and the tests). */
export const PG_MOMENTUM_BASE: ArcgisDataset = {
  id: PG_MOMENTUM_SOURCE, city: PG_MOMENTUM_DS.city, state: 'MD', tz: 'America/New_York', layerUrl: PG_MOMENTUM_LAYER,
  countyAnchor: PG_MOMENTUM_DS.countyAnchor,
  kind: 'permit', subtype: 'permit', idField: PG_ID_CANDIDATES[0], dateField: PG_DATE_CANDIDATES[0], dateType: 'date',
  titleFields: [PG_TEXT_CANDIDATES[0]], textFields: [PG_TEXT_CANDIDATES[0]], summaryFields: [PG_TEXT_CANDIDATES[0]], addressFields: [PG_ADDRESS_CANDIDATES[0]],
  windowForwardDays: 0, cadenceMinutes: 720, verified: true, probation: true, schemaUnverified: true,
  verifiedUrl: `${PG_MOMENTUM_LAYER}?f=json`, checkedOn: '2026-12-04', fieldSource: 'assumed',
  label: "Prince George's County open data: building permits",
  note: 'ON PROBATION, off unless HOLLER_PG_MOMENTUM_ENABLED. Columns picked at run time from the layer field list (pgcounty-momentum.ts).',
};

/** The layer's names that match a candidate list, in candidate order, each in the layer's own spelling. */
export function pickPresent(names: Iterable<string>, candidates: readonly string[]): string[] {
  const byUpper = new Map<string, string>();
  for (const n of names) byUpper.set(n.toUpperCase(), n);
  return candidates.map((c) => byUpper.get(c.toUpperCase())).filter((x): x is string => Boolean(x));
}

/**
 * The config for this run from the layer's field list (names and, when known, types), or the problem in words. The date column must be
 * an ArcGIS date type when the types are known.
 */
export function resolvePgMomentum(fields: { names: ReadonlySet<string>; types?: ReadonlyMap<string, string> }): { ds: ArcgisDataset; typeFields: string[] } | { problem: string } {
  const names = [...fields.names];
  const id = pickPresent(names, PG_ID_CANDIDATES)[0];
  const dates = pickPresent(names, PG_DATE_CANDIDATES).filter((n) => !fields.types || /esriFieldTypeDate/.test(fields.types.get(n) ?? ''));
  const date = dates[0];
  if (!id || !date) {
    const want = [!id ? `a permit number column (one of ${PG_ID_CANDIDATES.join(', ')})` : '', !date ? `an issue date column of date type (one of ${PG_DATE_CANDIDATES.join(', ')})` : ''].filter(Boolean);
    return { problem: `expected ${want.join(' and ')}` };
  }
  const text = pickPresent(names, PG_TEXT_CANDIDATES);
  const dateType = fields.types?.get(date) === 'esriFieldTypeDateOnly' ? 'dateOnly' : 'date';
  const contractor = pickPresent(names, PG_CONTRACTOR_CANDIDATES);
  const zip = pickPresent(names, PG_ZIP_CANDIDATES)[0];
  return {
    typeFields: pickPresent(names, PG_TYPE_CANDIDATES),
    ds: {
      ...PG_MOMENTUM_BASE,
      idField: id, dateField: date, dateType,
      titleFields: text.slice(0, 2), textFields: text, summaryFields: [...text.slice(0, 2), ...pickPresent(names, PG_STATUS_CANDIDATES).slice(0, 1)],
      addressFields: pickPresent(names, PG_ADDRESS_CANDIDATES).slice(0, 1),
      ...(zip ? { zipField: zip } : {}),
      ...(pickPresent(names, PG_STATUS_CANDIDATES)[0] ? { statusField: pickPresent(names, PG_STATUS_CANDIDATES)[0] } : {}),
      ...(pickPresent(names, PG_VALUE_CANDIDATES).length ? { valueFields: pickPresent(names, PG_VALUE_CANDIDATES) } : {}),
      ...(contractor.length
        ? { contacts: { verifiedUrl: `${PG_MOMENTUM_LAYER}?f=json`, checkedOn: '2026-12-04', fieldStatus: 'assumed' as const, assumedFields: contractor, orgs: [{ role: 'contractor' as const, nameFields: contractor }] } }
        : {}),
    },
  };
}

const round3 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);

/**
 * Review P2: the query answer with every row that is NOT a building permit cut to block level (address and point) before the shared
 * parser reads it. A building permit keeps its street address through the shared site-address rule. Pure.
 */
export function pgRowsToBlock(body: unknown, addressFields: readonly string[], typeFields: readonly string[]): unknown {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { features?: unknown }).features)) return body;
  const features = (body as { features: unknown[] }).features.map((f) => {
    if (!f || typeof f !== 'object') return f;
    const feat = f as { attributes?: Record<string, unknown>; geometry?: { x?: unknown; y?: unknown } | null };
    const a = { ...(feat.attributes ?? {}) };
    const building = typeFields.length > 0 && isBuildingPermitType(typeFields.map((k) => (typeof a[k] === 'string' ? a[k] : '')).join(' / '));
    for (const k of addressFields) {
      const raw = typeof a[k] === 'string' ? (a[k] as string) : '';
      a[k] = building ? strictSiteAddress(raw) : blockAddress(strictSiteAddress(raw));
    }
    const geometry = !building && feat.geometry && typeof feat.geometry === 'object' ? { ...feat.geometry, x: round3(feat.geometry.x), y: round3(feat.geometry.y) } : feat.geometry;
    return { ...feat, attributes: a, ...(geometry !== undefined ? { geometry } : {}) };
  });
  return { ...(body as object), features };
}

/** True while the old Socrata set is switched off (never both: one permit would make two cards). */
export function pgSocrataDisabled(): boolean {
  return !SOCRATA_DATASETS.some((d) => d.id === PG_SOCRATA_SOURCE && d.verified);
}

export function buildPgMomentumAdapter(): Adapter {
  return {
    id: PG_MOMENTUM_SOURCE,
    label: PG_MOMENTUM_BASE.label as string,
    kind: 'permit',
    cadenceMinutes: PG_MOMENTUM_BASE.cadenceMinutes,
    probation: true,
    access: 'open-data-api',
    apiEndpoint: PG_MOMENTUM_LAYER,
    sourceUrl: PG_MOMENTUM_LAYER,
    enabled: r48Reader(R48_FLAGS.pgMomentum),
    flag: R48_FLAGS.pgMomentum,
    extraFlags: [{ name: `${PG_SOCRATA_SOURCE} disabled (one permit source for the county)`, on: pgSocrataDisabled }],
    async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
      const now = ctx.now ?? new Date();
      try {
        const fields = await layerFields(PG_MOMENTUM_BASE, ctx, now);
        if (!fields) {
          ctx.log(`error: ${PG_MOMENTUM_SOURCE}: could not read the layer's field list; no query sent this run (why: ${fieldReadWhy(PG_MOMENTUM_BASE) ?? 'no field list'})`);
          return [];
        }
        const r = resolvePgMomentum(fields);
        if ('problem' in r) {
          const have = [...fields.names].sort().slice(0, 40).join(', ');
          ctx.log(`error: schema mismatch: ${r.problem}; columns in the layer: ${have || 'none'} (${PG_MOMENTUM_SOURCE}: from the layer's field list; no query sent)`);
          return [];
        }
        // The shared ArcGIS adapter makes the requests; its main query answer passes through pgRowsToBlock first.
        const addressFields = r.ds.addressFields ?? [];
        const wrapped: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const res = await ctx.fetch(input, init);
          const url = String(input);
          if (!res.ok || !url.startsWith(`${PG_MOMENTUM_LAYER}/query?`)) return res;
          let body: unknown;
          try {
            body = JSON.parse(await res.text());
          } catch {
            return new Response('', { status: res.status, headers: res.headers });
          }
          return new Response(JSON.stringify(pgRowsToBlock(body, addressFields, r.typeFields)), { status: res.status, headers: { 'Content-Type': 'application/json' } });
        }) as typeof fetch;
        return await buildArcgisAdapter(r.ds).fetch({ ...ctx, fetch: wrapped });
      } catch (e) {
        ctx.log(`error: ${PG_MOMENTUM_SOURCE}: ${e instanceof Error ? e.message : String(e)}`);
        return [];
      }
    },
  };
}

export const adapters: Adapter[] = [buildPgMomentumAdapter()];
