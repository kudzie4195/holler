import { HOLLER_UA } from '@/lib/user-agent';
import { classifyText } from '@/lib/signals/categories';
import type { Adapter, AdapterContext, SignalInput } from '@/lib/signals/types';
import { env } from '@/lib/env';
import { findCity, naicsToCategories, normalizeState } from './usaspending';
import { storedSetAside } from '@/lib/signals/sam-notice';
import { actualNamesPhrase } from '@/lib/signals/schema-check';

/**
 * SAM.gov Get Opportunities Public API v2.
 * Docs (confirmed 2026-11-17 by fetching https://open.gsa.gov/api/get-opportunities-public-api/):
 *  - GET https://api.sam.gov/opportunities/v2/search?api_key=...&postedFrom=MM/dd/yyyy&postedTo=MM/dd/yyyy&limit=<=1000&offset=0
 *    postedFrom/postedTo are mandatory and at most 1 year apart; `offset` is documented as "Page index" (default 0), so page N is offset=N;
 *    optional ncode (<=6 digits), state, ptype (u,p,a,r,s,o,g,k,i).
 *  - response: totalRecords, limit, offset, opportunitiesData[], links[]. Item keys: noticeId, title, solicitationNumber, department, subTier,
 *    office, postedDate (YYYY-MM-DD), type, baseType, archiveType, archiveDate, typeOfSetAsideDescription, typeOfSetAside, responseDeadLine,
 *    naicsCode (string or null), classificationCode, active, award, pointOfContact, description (a URL, not text), organizationType,
 *    officeAddress{zipcode,city (string),countryCode,state (string)}, placeOfPerformance{city{code,name},state{code},country{code},streetAddress,zip}
 *    (null when absent), additionalInfoLink, uiLink, links. A second documented example uses fullParentPathName/fullParentPathCode/resourceLinks instead.
 *  - errors: 400 (bad dates/limit), 401, 403 (invalid or missing api_key), 404 "No Data found", 500. 429 is not documented.
 *  - daily quota by role, from the official API page https://open.gsa.gov/api/entity-api ("Default API Daily Rate Limit", checked 2026-11-25):
 *    non-federal user with no SAM.gov role 10 requests/day, with a role 1,000/day, federal user 1,000/day, non-federal system account 1,000/day,
 *    federal system account 10,000/day. The Get Opportunities page itself gives no number ("Request per day are limited based on the federal or
 *    non-federal or general roles"). This adapter makes at most 3 calls per run and runs twice a day, so a key with no role (10/day) is enough
 *    for the steady state. The one-off backfill (lib/signals/sam-backfill.ts) keeps its own daily budget under that limit.
 *  - round 33 (checked 2026-11-25): rdlfrom / rdlto (response deadline, MM/dd/yyyy, "if response date From & To is provided, then the date range is
 *    1 year"), ptype (one code per call: u p a r s o g k i), state (place of performance state) and typeOfSetAside are optional request parameters.
 *    Set-aside in the response: the examples use typeOfSetAside + typeOfSetAsideDescription, the field table lists setAsideCode + setAside; both
 *    are read. The 18 documented codes are in lib/signals/sam-notice.ts.
 * Not confirmed: whether `offset` really is a page index in production (the docs say so; one third-party note calls it a record skip for another SAM API).
 * The "reponseDeadLine" typo in the request table is request-side only; the response key is read as responseDeadLine, with the typo as a fallback.
 */

const ENDPOINT = 'https://api.sam.gov/opportunities/v2/search';
const UA = HOLLER_UA;
const PAGE = 1000;
const MAX_PAGES = 3;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

function nameOrCode(v: unknown): { name: string; code: string } {
  if (isObj(v)) return { name: str(v.name), code: str(v.code) };
  return { name: str(v), code: str(v) };
}

/**
 * A bare date ("2026-12-05") is stored at midnight UTC for a posted date, and at NOON UTC for a response deadline, so every US time zone
 * reads it as that same day. Midnight UTC is not used for a deadline: a real 7 PM Eastern or 4 PM Pacific deadline is also 00:00Z of the next
 * day, and the two must stay apart.
 */
function isoFromPosted(v: unknown, bareAt: '00:00:00' | '12:00:00' = '00:00:00'): string | null {
  const t = str(v);
  if (!t) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T${bareAt}Z` : t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * What happened to every notice of one response (round 37). `rows` is the notices in the response; `usable` those with an id and a title;
 * the `dropped` counts say why the rest were left out by Holler's own rules, so a response that parses to nothing can be told apart:
 *  - a QUIET window: every notice was dropped by a rule that is Holler's own choice (an award, a goods purchase, a NAICS outside the trades),
 *    which is what a weekend of automated supply buys looks like;
 *  - a CHANGED SHAPE: a field the parser needs is missing, null or empty on SAM_SHAPE_SHARE (30%) or more of the notices (no id or title,
 *    no type, naicsCode or postedDate, or in-trade notices with no state of performance). One odd notice (a military mail code, say) cannot
 *    hide it: the share is of the notices that could have carried the field, not "all of them".
 * `seen` counts the notices that carry each key WITH a value (a key set to null or "" counts as missing).
 */
export interface SamParseReport {
  items: SignalInput[];
  rows: number;
  usable: number;
  dropped: { noIdTitle: number; notice: number; supply: number; offTrade: number; noPlace: number; error: number };
  /** notices that passed the id, type, supply and trade rules (they would be stored if the place of performance reads) */
  inTrade: number;
  /** of those, the notices with no state of performance at all (key gone, null, or no state in it) */
  inTradeNoPlace: number;
  seen: { type: number; naicsCode: number; placeOfPerformance: number; postedDate: number };
  /** key names of the first notice (names only, at most 40) */
  firstKeys: string[];
}

/** A key that carries something: not missing, not null, not an empty string, not an empty object. */
function hasValue(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (isObj(v)) return Object.keys(v).length > 0;
  return true;
}

function samKeyNames(v: unknown, cap = 40): string[] {
  return isObj(v) ? Object.keys(v).filter((k) => /^[A-Za-z_][\w.-]{0,40}$/.test(k)).slice(0, cap) : [];
}

/** Pure parser for a SAM opportunities response, with the reasons. Drops award notices and anything outside our trades. Never throws. */
export function parseSamReport(raw: unknown): SamParseReport {
  const rep: SamParseReport = {
    items: [],
    rows: 0,
    usable: 0,
    dropped: { noIdTitle: 0, notice: 0, supply: 0, offTrade: 0, noPlace: 0, error: 0 },
    inTrade: 0,
    inTradeNoPlace: 0,
    seen: { type: 0, naicsCode: 0, placeOfPerformance: 0, postedDate: 0 },
    firstKeys: [],
  };
  try {
    const data = isObj(raw) ? raw.opportunitiesData : null;
    if (!Array.isArray(data)) return rep;
    rep.rows = data.length;
    rep.firstKeys = samKeyNames(data.find(isObj));
    const out = rep.items;
    for (const item of data) {
      try {
        if (!isObj(item)) {
          rep.dropped.noIdTitle++;
          continue;
        }
        if (hasValue(item.type)) rep.seen.type++;
        if (hasValue(item.naicsCode)) rep.seen.naicsCode++;
        if (hasValue(item.placeOfPerformance)) rep.seen.placeOfPerformance++;
        if (hasValue(item.postedDate)) rep.seen.postedDate++;
        const noticeId = str(item.noticeId);
        const title = str(item.title);
        if (!noticeId || !title) {
          rep.dropped.noIdTitle++;
          continue;
        }
        rep.usable++;
        const type = str(item.type);
        if (/award|justification|special notice|sale of surplus/i.test(type)) {
          rep.dropped.notice++;
          continue;
        }

        const naics = str(item.naicsCode);
        // Supply buys are not jobs for a local trade: goods NAICS (manufacturing 31-33, wholesale 42, retail 44-45)
        // or a numeric federal supply class prefix in the title ("36--GENERATOR", "49--REPAIR KIT"). Service codes are letters.
        if (isSupplyBuy(naics, title)) {
          rep.dropped.supply++;
          continue;
        }
        let categories = naicsToCategories(naics);
        // A NAICS outside Holler's trades (equipment rental 5324, elevator 238290, ...) is not a local-trade job: no title guessing.
        if (naics && categories.length === 0) {
          rep.dropped.offTrade++;
          continue;
        }
        // Federal custodial contracts are commercial janitorial work, never a house cleaner's job.
        categories = categories.filter((c) => c !== 'cleaning');
        // NAICS 561730 (landscaping services) also covers snow removal contracts: the title decides.
        if (/\bsnow\b/i.test(title)) categories = ['snow-removal'];
        if (categories.length === 0) categories = classifyText(title);
        if (categories.length === 0) {
          rep.dropped.offTrade++;
          continue;
        }

        rep.inTrade++;
        const pop = isObj(item.placeOfPerformance) ? item.placeOfPerformance : {};
        // Place of performance only. The contracting office is often in another state (a Mobile, AL office buying for Tyndall AFB,
        // FL), so its city never stands in for where the work is. No state of performance: the work cannot be placed, skip it.
        const rawCity = nameOrCode(pop.city).name;
        const cityN = /[A-Za-z]/.test(rawCity) ? rawCity : ''; // "0" and other codes are not a city
        const stateN = nameOrCode(pop.state);
        const stateCode = normalizeState(stateN.code) ?? normalizeState(stateN.name);
        if (!stateCode || !US_STATES.has(stateCode)) {
          // AE/AP/AA military mail codes and abroad are not local work. Only "no state at all" counts toward a possible shape change.
          rep.dropped.noPlace++;
          if (!stateN.code && !stateN.name) rep.inTradeNoPlace++;
          continue;
        }
        const city = findCity(cityN, stateCode);
        const zip = str(pop.zip).slice(0, 5) || null;
        const posted = isoFromPosted(item.postedDate);
        const deadline = isoFromPosted(item.responseDeadLine ?? item.reponseDeadLine, '12:00:00');
        // Set-aside (round 33): the documented code, else the code its description names, else none. Stored in data, so no column is needed.
        const asideDesc = (str(item.typeOfSetAsideDescription) || str(item.setAside)).slice(0, 120);
        const setAside = storedSetAside(str(item.typeOfSetAside) || str(item.setAsideCode), asideDesc);
        const agency = str(item.fullParentPathName).split('.').filter(Boolean).slice(0, 2).join(' / ');

        out.push({
          source: 'sam-gov',
          externalId: noticeId,
          kind: 'contract',
          title: `Federal bid in ${cityN ? `${cityN}, ${stateCode}` : stateCode}: ${title.slice(0, 120)}`,
          summary:
            [type, agency, naics && `NAICS ${naics}`, deadline && `responses due ${deadline.slice(0, 10)}`]
              .filter(Boolean)
              .join(' | ')
              .slice(0, 280) || null,
          url: str(item.uiLink) || `https://sam.gov/opp/${encodeURIComponent(noticeId)}/view`,
          lat: city?.lat ?? null,
          lon: city?.lon ?? null,
          city: city?.name ?? (cityN || null),
          state: stateCode,
          zip,
          categories,
          severity: 2,
          occurredAt: posted ?? new Date().toISOString(),
          expiresAt: deadline,
          data: {
            solicitationNumber: str(item.solicitationNumber) || null,
            naics: naics || null,
            type: type || null,
            // Only the code is kept: the API's own description text is not stored.
            ...(setAside ? { setAside } : {}),
          },
        });
      } catch {
        // skip malformed notice
        rep.dropped.error++;
      }
    }
    return rep;
  } catch {
    return rep;
  }
}

/** Pure parser for a SAM opportunities response. Drops award notices and anything outside our trades. */
export function parseSam(raw: unknown): SignalInput[] {
  return parseSamReport(raw).items;
}

/** Fewest in-trade notices that can show the place of performance moved (a quiet weekend has two or three in-trade notices at most). */
export const SAM_PLACE_SHAPE_MIN = 3;
/** Fewest usable notices before the share of a missing key means anything. */
export const SAM_SHAPE_MIN_NOTICES = 10;
/** A key missing or null on this share of the notices that could carry it is a changed shape (not only when it is missing on all of them). */
export const SAM_SHAPE_SHARE = 0.3;
/** A response this large that parses to nothing is checked for a changed shape (a small one may simply hold nothing for us). */
export const SAM_LARGE_PAGE = 25;

/**
 * Is a response that parsed to nothing a CHANGED SHAPE (returns what is wrong, in words and names only) or a QUIET window (null)?
 * Called only when rows came back and none parsed. A quiet window is the common case at a weekend: the notices are mostly automated goods
 * purchases and awards, all of which Holler drops on purpose. Round 37 review: the test is a share (30%) of the notices that could carry a
 * field, so one notice that is genuinely outside the US, or a few notices that still have the field, cannot mask a field that moved.
 */
export function samShapeProblem(rep: SamParseReport): string | null {
  if (rep.rows === 0 || rep.items.length > 0) return null;
  if (rep.usable === 0) return 'no notice has both noticeId and title';
  if (rep.rows >= SAM_LARGE_PAGE) {
    const bad: string[] = [];
    if (rep.usable >= SAM_SHAPE_MIN_NOTICES) {
      for (const k of ['type', 'naicsCode', 'postedDate'] as const) {
        const missing = rep.usable - rep.seen[k];
        if (missing === rep.usable) bad.push(`no notice has ${k}`);
        else if (missing / rep.usable >= SAM_SHAPE_SHARE) bad.push(`${k} is missing or null on ${missing} of ${rep.usable} notices`);
      }
    }
    if (rep.inTrade >= SAM_PLACE_SHAPE_MIN && rep.inTradeNoPlace / rep.inTrade >= SAM_SHAPE_SHARE) {
      bad.push(`${rep.inTradeNoPlace} of ${rep.inTrade} in-trade notices have no state in placeOfPerformance`);
    }
    if (bad.length) return bad.join('; ');
  }
  return null;
}

/** "none for our trades (120 goods purchases, 30 awards or special notices, 38 outside our trades, 2 outside the US)": the quiet-window line's reasons. */
export function samQuietReasons(rep: SamParseReport): string {
  const d = rep.dropped;
  return [
    d.supply && `${d.supply} goods purchases`,
    d.notice && `${d.notice} awards or special notices`,
    d.offTrade && `${d.offTrade} outside our trades`,
    d.noPlace && `${d.noPlace} with no US place of performance`,
    d.noIdTitle && `${d.noIdTitle} without an id or title`,
    d.error && `${d.error} unreadable`,
  ]
    .filter(Boolean)
    .join(', ');
}

function mdY(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/${d.getUTCFullYear()}`;
}

/** `page` is the zero-based page index: the docs define `offset` as a page index, not a record offset. */
export function buildSamUrl(apiKey: string, since: Date, now: Date, page = 0): string {
  const from = new Date(Math.max(since.getTime(), now.getTime() - 7 * 86_400_000));
  const p = new URLSearchParams({
    api_key: apiKey,
    postedFrom: mdY(from),
    postedTo: mdY(now),
    limit: String(PAGE),
    offset: String(page),
  });
  return `${ENDPOINT}?${p.toString()}`;
}

/** Structural counts for the silent-empty check: notices that carry an id and a title. */
export function samRowStats(raw: unknown): { rows: number; usable: number } | null {
  const data = isObj(raw) ? raw.opportunitiesData : null;
  if (!Array.isArray(data)) return null;
  let usable = 0;
  for (const it of data) if (isObj(it) && str(it.noticeId) && str(it.title)) usable++;
  return { rows: data.length, usable };
}

const sam: Adapter = {
  id: 'sam-gov',
  label: 'Federal bid opportunities (SAM.gov)',
  kind: 'contract',
  cadenceMinutes: 720,
  requiresEnv: ['SAM_API_KEY'],
  sourceUrl: 'https://sam.gov/',
  async fetch(ctx: AdapterContext): Promise<SignalInput[]> {
    const key = ctx.env.SAM_API_KEY ?? env.SAM_API_KEY;
    if (!key) {
      ctx.log('sam-gov: SAM_API_KEY missing');
      return [];
    }
    const all: SignalInput[] = [];
    try {
      const now = new Date();
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await ctx.fetch(buildSamUrl(key, ctx.since, now, page), {
          headers: { Accept: 'application/json', 'User-Agent': UA },
          signal: AbortSignal.timeout(15000),
        });
        const text = await res.text();
        if (!res.ok) {
          // The docs list 404 "No Data found" for an empty window: that is a quiet day, not a failure.
          if (res.status === 404 && /no data found/i.test(text)) break;
          const hint = res.status === 401 || res.status === 403 ? ' (api_key invalid, missing or not allowed)' : res.status === 429 ? ' (daily request quota exhausted)' : '';
          const detail = /^\s*</.test(text) ? '' : ` ${text.replace(/\s+/g, ' ').slice(0, 120)}`;
          ctx.log(`error: sam-gov HTTP ${res.status}${hint}${detail}`);
          break;
        }
        let json: Obj;
        try {
          json = JSON.parse(text) as Obj;
        } catch {
          ctx.log(`error: sam-gov ${/^\s*</.test(text) ? 'returned an HTML page instead of JSON' : 'returned non-JSON text'}`);
          break;
        }
        const stats = samRowStats(json);
        if (!stats) {
          const keys = isObj(json) ? Object.keys(json).slice(0, 8).join(',') : typeof json;
          ctx.log(`error: sam-gov response has no opportunitiesData array, wrapper may have changed (top-level keys: ${keys})`);
          break;
        }
        const rep = parseSamReport(json);
        const parsed = rep.items;
        // Most notices are outside our trades, so a page may legitimately parse to nothing. It is a changed shape only when a field the parser
        // needs is gone (samShapeProblem); otherwise it is a quiet window and says so without the word "error" (a weekend of goods purchases).
        if (stats.rows > 0 && parsed.length === 0 && (stats.usable === 0 || stats.rows >= SAM_LARGE_PAGE)) {
          const problem = samShapeProblem(rep);
          if (problem) {
            const keys = actualNamesPhrase('first notice', rep.firstKeys);
            ctx.log(`error: parsed 0 of ${stats.rows} rows, shape may have changed: ${problem}${keys ? `; ${keys}` : ''}`);
          } else {
            ctx.log(`sam-gov: ${stats.rows} notices read, none for our trades (${samQuietReasons(rep)})`);
          }
        }
        all.push(...parsed);
        const total = Number(json?.totalRecords);
        if (!Number.isFinite(total) || (page + 1) * PAGE >= total) break;
      }
    } catch (e) {
      ctx.log(`error: sam-gov ${e instanceof Error ? e.message : String(e)}`);
    }
    return all;
  },
};

export const adapters: Adapter[] = [sam];

/** True when a SAM notice is a purchase of goods rather than work a local business would do. */
export function isSupplyBuy(naics: string | null | undefined, title: string): boolean {
  const n = (naics ?? '').replace(/\D/g, '');
  if (/^(3[1-3]|42|4[45])/.test(n)) return true;
  return /^\s*\d{2,4}--/.test(title);
}

const US_STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR'.split(' '));
