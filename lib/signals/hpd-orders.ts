/**
 * NYC HPD housing code orders (socrata-nyc-hpd-violations): the per-building rule (lib/signals/proposed-labels.ts PROPOSED_RULES
 * `nyc-hpd-per-building`, LAUNCH.md "Round 20 violations").
 *
 * The public HPD row is stored WITHOUT its order text (NOVDescription is classified, never printed) and without its class, so the label
 * rules cannot read either from a stored row. The adapter therefore reads them once, at parse time (lib/signals/adapters/socrata.ts, the
 * dataset's `hpdOrders` flag), and keeps only a fixed code in `data.hpd` (never the order text, never the apartment). At ingest
 * (lib/signals/repeat-marks.ts markRepeats) the code becomes one fixed summary part, which every label reader already selects, and a heat or
 * hot water order that is the first one at its building this heating season gets a second part. The rule `nyc-hpd-per-building`
 * (lib/signals/lead-rules.ts RULES) reads those parts:
 *
 *   - heat (Adm. Code 27-2028 to 27-2030): HVAC gets ONE heads-up per building per heating season (Oct 1 to May 31); other heat orders
 *     at that building that season, and every heat order outside the season, are feed only;
 *   - hot water (27-2031): the same, for plumbing;
 *   - "provide ready access to building's heating system" (27-2033): paperwork, feed only;
 *   - an order that names an apartment: feed only;
 *   - a building-wide order (public hall, cellar, roof, boiler room, ...): class C keeps the reviewed violation logic (a named repair is
 *     urgent, a handyman next to a specialist and an unnamed order a heads-up, the general contractor feed only), painting at most a
 *     heads-up; class B is feed only. The orders of one building on one day that mean the same thing for every trade are already one card
 *     (repeat-marks.ts violationVisits, keyed by the building, socrata.ts visitKeyFor): at most one card per building per trade per day;
 *   - no code, or a location the order text does not state: feed only (fails closed).
 *
 * Nothing here imports the label engine, so lib/signals/carry.ts can strip these parts from incoming summaries without a cycle.
 */

export const HPD_SOURCE = 'socrata-nyc-hpd-violations';
/**
 * Round 45 (HOLLER_NYC_HEAT_LIVE): the same HPD dataset, heat and hot water orders only, as a LIVE source (viol-datasets.ts). Its rows get the
 * same codes, the same season marks (repeat-marks.ts, read from its own stored rows) and the same rule (lead-rules.ts nyc-hpd-per-building).
 */
export const NYC_HPD_HEAT_SOURCE = 'socrata-nyc-hpd-heat';
/** Every source whose rows carry data.hpd. */
export const HPD_SOURCES: readonly string[] = [HPD_SOURCE, NYC_HPD_HEAT_SOURCE];

/** The fixed codes the adapter writes into data.hpd. */
export type HpdCode = 'c-bldg' | 'b-bldg' | 'apt' | 'unk' | 'heat' | 'hot-water' | 'heat-access';
export const HPD_CODES: readonly HpdCode[] = ['c-bldg', 'b-bldg', 'apt', 'unk', 'heat', 'hot-water', 'heat-access'];

/** The summary part each code becomes (members read it on the card). 'unk' writes nothing: no part means feed only. */
export const HPD_NOTES: Readonly<Record<HpdCode, string | null>> = {
  'c-bldg': 'HPD class C (immediately hazardous), building-wide',
  'b-bldg': 'HPD class B (hazardous), building-wide',
  apt: 'HPD order for one apartment',
  unk: null,
  heat: 'HPD heat order',
  'hot-water': 'HPD hot water order',
  'heat-access': 'HPD order to give access to the heating system',
};

/** The second part on the first heat (hot water) order at a building in a heating season. */
export const HPD_SEASON_NOTES: Readonly<Record<'heat' | 'hot-water', string>> = {
  heat: 'First HPD heat order at this building this heating season',
  'hot-water': 'First HPD hot water order at this building this heating season',
};

const ALL_NOTES: ReadonlySet<string> = new Set([...Object.values(HPD_NOTES).filter((n): n is string => !!n), ...Object.values(HPD_SEASON_NOTES)]);

/** Is this summary part one of the notes this file writes? (lib/signals/carry.ts stripNotes removes them from incoming summaries.) */
export const isHpdNote = (part: string) => ALL_NOTES.has(part.trim());

// ---- the adapter side: order text and class to a code ------------------------------------------------------------------------------

// Adm. Code section numbers as HPD prints them ("§ 27-2029 ADM CODE ..."), and the wording of the same orders.
const HEAT_ACCESS_RE = /\b27-2033\b|ready access to (?:the )?building'?s heating system|access to (?:the )?heating system/i;
const HOT_WATER_RE = /\b27-2031\b|provide (?:an adequate supply of )?hot water/i;
const HEAT_RE = /\b27-20(?:28|29|30)\b|provide (?:adequate |sufficient )?heat\b|\bsupply of heat\b/i;
/** An apartment named in the location tail ("LOCATED AT APT 2A", "IN THE ENTIRE APARTMENT"). */
const APARTMENT_RE = /\bapt\.?\s*[a-z0-9]|\bapartment\b|\bunit\s+[a-z0-9]/i;
/** A building-wide place in the location tail. */
const BUILDING_WIDE_RE =
  /\bpublic (?:hall|halls|hallway|stair|stairs|area|areas)\b|\bentire (?:building|premises)\b|\bthroughout the building\b|\bcellar\b|\bbasement\b|\broof\b|\bboiler room\b|\bbulkhead\b|\bfire escape\b|\blobby\b|\bvestibule\b|\bcourtyard\b|\b(?:front|rear|side) yard\b|\bstair(?:way|well|case)?s?\b|\bexterior\b|\bfacade\b|\bmain entrance\b|\bbuilding entrance\b|\bcompactor room\b|\blaundry room\b|\bmeter room\b|\bmotor room\b/i;

/**
 * The code of one HPD row, from its class column and its order text (both read at parse time only). Heat, hot water and heating access
 * orders are recognised first, whatever their location; then an apartment named anywhere makes the order apartment-level (the
 * conservative side: never urgent); then a building-wide place with class C or B; anything else is 'unk' (feed only).
 */
export function hpdCodeOf(cls: string, order: string): HpdCode {
  const text = order ?? '';
  if (HEAT_ACCESS_RE.test(text)) return 'heat-access';
  if (HOT_WATER_RE.test(text)) return 'hot-water';
  if (HEAT_RE.test(text)) return 'heat';
  if (APARTMENT_RE.test(text)) return 'apt';
  if (BUILDING_WIDE_RE.test(text)) {
    const c = (cls ?? '').trim().toUpperCase();
    if (c === 'C') return 'c-bldg';
    if (c === 'B') return 'b-bldg';
  }
  return 'unk';
}

export const isHpdCode = (v: unknown): v is HpdCode => typeof v === 'string' && (HPD_CODES as readonly string[]).includes(v);
export const isSeasonCode = (c: unknown): c is 'heat' | 'hot-water' => c === 'heat' || c === 'hot-water';

// ---- the label side: summary parts to facts ----------------------------------------------------------------------------------------

export interface HpdFacts {
  /** The code the summary's note names, or null (no note: an old row, or a location the order did not state). */
  code: HpdCode | null;
  /** The first heat (hot water) order at its building this heating season. */
  seasonFirst: boolean;
}

export function hpdFactsOf(summary: string | null | undefined): HpdFacts {
  const parts = (summary ?? '').split(' | ').map((p) => p.trim());
  let code: HpdCode | null = null;
  for (const c of HPD_CODES) {
    const note = HPD_NOTES[c];
    if (note && parts.includes(note)) {
      code = c;
      break;
    }
  }
  const seasonFirst = isSeasonCode(code) && parts.includes(HPD_SEASON_NOTES[code]);
  return { code, seasonFirst };
}

/** The summary with the code's note (and the season note) appended, once each. */
export function withHpdNotes(summary: string | null | undefined, code: HpdCode, seasonFirst = false): string | null {
  const add = [HPD_NOTES[code], seasonFirst && isSeasonCode(code) ? HPD_SEASON_NOTES[code] : null].filter((n): n is string => !!n);
  const parts = summary && summary.trim() ? summary.split(' | ') : [];
  for (const n of add) if (!parts.some((p) => p.trim() === n)) parts.push(n);
  return parts.length ? parts.join(' | ') : null;
}

// ---- heating season ----------------------------------------------------------------------------------------------------------------

/**
 * The heating season a date falls in (NYC Adm. Code 27-2029: October 1 to May 31), named by the year it starts: "2026" for Oct 1 2026 to
 * May 31 2027. Null from June to September (no heat season: a heat order then makes no card). The date is read as written (HPD dates are
 * New York calendar days).
 */
export function heatingSeasonOf(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso ?? '');
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month >= 10) return String(year);
  if (month <= 5) return String(year - 1);
  return null;
}

/** October 1 of the season's first year, as the start of the stored-row read. */
export const seasonStartIso = (season: string) => `${season}-10-01T00:00:00Z`;

export interface SeasonRow {
  /** Building key (repeat-marks.ts buildingKeyOf). */
  building: string;
  code: 'heat' | 'hot-water';
  season: string;
  id: string;
  /** occurred_at in ms. */
  t: number;
  stored: boolean;
  /** Stored rows: already carries the season note. */
  marked?: boolean;
}

/**
 * The arriving rows that are the first heat (hot water) order at their building this season: no stored row of the same building, code and
 * season carries the season note, and among the arriving rows of that key it is the earliest (then the lowest id). A row fetched again
 * (its id already stored) is never marked twice.
 */
export function seasonFirsts(rows: readonly SeasonRow[]): Set<string> {
  const out = new Set<string>();
  const storedIds = new Set(rows.filter((r) => r.stored).map((r) => r.id));
  const groups = new Map<string, SeasonRow[]>();
  for (const r of rows) {
    const k = `${r.building}|${r.code}|${r.season}`;
    const g = groups.get(k) ?? [];
    g.push(r);
    groups.set(k, g);
  }
  for (const g of groups.values()) {
    if (g.some((r) => r.stored && r.marked)) continue;
    const fresh = g.filter((r) => !r.stored && !storedIds.has(r.id)).sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (fresh.length) out.add(fresh[0].id);
  }
  return out;
}
