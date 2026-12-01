/**
 * Round 40 (HOLLER_ALERT_CARDS_V2, HOLLER_ALERT_PRO_TIMING, HOLLER_WEEKLY_RECAP): what the notify route reads and works out for the
 * redesigned email, kept apart from the route so it can be tested. Every read here is made only while one of the switches is on, and
 * every failure gives an empty answer: the email then goes out without that part, never not at all.
 */
import { haversineMi } from '@/lib/geo';
import { parseExtraAreas } from '@/lib/plan/areas';
import { keywordHit, parseKeywords } from '@/lib/plan/keywords';
import { PLAN_LIMITS, type Tier } from '@/lib/plan/limits';
import { hasApproxReach } from '@/lib/signals/approx-location';
import { dropHiddenBids, isBidSignal } from '@/lib/signals/bid-sources';
import { chunk } from './notify-logic';
import type { StillOpenBid } from './alert-v2';

/** The member's own area columns (holler_profiles), read on their own. */
export interface MemberArea {
  user_id: string;
  zip: string | null;
  city: string | null;
  state: string | null;
  lat: number | null;
  lon: number | null;
  radius_mi: number | null;
  extra_areas: unknown;
  keywords: unknown;
}

export const MEMBER_AREA_COLUMNS = 'user_id, zip, city, state, lat, lon, radius_mi, extra_areas, keywords';

type Res<T> = PromiseLike<{ data: T | null; error: unknown }>;
interface Q<T> extends Res<T> {
  select(c: string): Q<T>;
  eq(c: string, v: unknown): Q<T>;
  in(c: string, v: unknown[]): Q<T>;
  gte(c: string, v: string): Q<T>;
  order(c: string, o?: { ascending?: boolean }): Q<T>;
  limit(n: number): Q<T>;
}
export interface DataDb {
  from(table: string): unknown;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The area columns of these members. Any failure (a column missing, the network): an empty map. Never throws. */
export async function readMemberAreas(db: DataDb, ids: readonly string[]): Promise<Map<string, MemberArea>> {
  const out = new Map<string, MemberArea>();
  try {
    for (const part of chunk(ids)) {
      const { data, error } = await (db.from('holler_profiles') as Q<Array<Record<string, unknown>>>).select(MEMBER_AREA_COLUMNS).in('user_id', part);
      if (error) return new Map();
      for (const r of data ?? []) {
        if (!r || typeof r.user_id !== 'string') continue;
        out.set(r.user_id, { user_id: r.user_id, zip: str(r.zip), city: str(r.city), state: str(r.state), lat: num(r.lat), lon: num(r.lon), radius_mi: num(r.radius_mi), extra_areas: r.extra_areas, keywords: r.keywords });
      }
    }
  } catch {
    return new Map();
  }
  return out;
}

export interface AreaPoint {
  label: string;
  lat: number;
  lon: number;
}

/** Main area first, then the extra areas the plan allows (Pro: 2). Labelled by town when the towns differ, else by ZIP. */
export function memberAreaPoints(a: MemberArea | undefined, tier: Tier): AreaPoint[] {
  if (!a) return [];
  const raw: Array<{ zip: string | null; city: string | null; lat: number | null; lon: number | null }> = [{ zip: a.zip, city: a.city, lat: a.lat, lon: a.lon }];
  for (const x of parseExtraAreas(a.extra_areas).slice(0, PLAN_LIMITS[tier].extraAreas)) raw.push({ zip: x.zip, city: x.city, lat: x.lat, lon: x.lon });
  const cities = raw.map((r) => (r.city ?? '').toLowerCase());
  const distinctTowns = cities.every((c) => c) && new Set(cities).size === cities.length;
  return raw
    .filter((r): r is { zip: string | null; city: string | null; lat: number; lon: number } => r.lat !== null && r.lon !== null)
    .map((r) => ({ label: (distinctTowns ? r.city : r.zip) ?? r.zip ?? r.city ?? '', lat: r.lat, lon: r.lon }));
}

/** "78701" (or the town) for "near ...". */
export function homePlaceOf(a: MemberArea | undefined): string | null {
  return a?.zip ?? a?.city ?? null;
}

export interface ItemExtras {
  distanceMi: number | null;
  approxMi: number | null;
  countyWide: boolean;
  areaTag: string | null;
  keyword: string | null;
}

/**
 * What a card shows beyond the DigestItem. Distance: holler_matches.distance_mi (one decimal). A record matched through the approximate
 * location reach (lib/signals/approx-location.ts hasApproxReach: city bids, Cobb rows, county weather alerts) has no stored distance; its
 * stand-in point's distance to the nearest area is printed as "about N mi", and "county-wide" when that is past the member's radius (it
 * matched only because of the radius + 15 mi rule). A city-centre row (approxLocation only) prints no distance, as everywhere else.
 * Area tag: Pro with more than one area, the nearest area. Keyword: Pro, a record no trade of the member carries, that a watch names.
 */
export function itemExtras(
  s: { lat?: number | null; lon?: number | null; source?: string | null; loc?: string | null; title?: string | null; summary?: string | null },
  distanceMi: number | null | undefined,
  ctx: { areas: AreaPoint[]; radiusMi: number | null; tier: Tier; keywords: string[]; trade: string | null | undefined },
): ItemExtras {
  const lat = num(s.lat);
  const lon = num(s.lon);
  let nearest: { label: string; d: number } | null = null;
  if (lat !== null && lon !== null) {
    for (const a of ctx.areas) {
      const d = haversineMi(a.lat, a.lon, lat, lon);
      if (!nearest || d < nearest.d) nearest = { label: a.label, d };
    }
  }
  const stored = num(distanceMi);
  const reach = hasApproxReach({ source: s.source ?? null, data: s.loc ? { loc: s.loc } : null });
  const approxMi = stored === null && reach && nearest ? Math.round(nearest.d) : null;
  const radius = ctx.radiusMi && ctx.radiusMi > 0 ? ctx.radiusMi : 25;
  return {
    distanceMi: stored === null ? null : Math.round(stored * 10) / 10,
    approxMi,
    countyWide: approxMi !== null && nearest !== null && nearest.d > radius,
    areaTag: ctx.tier === 'pro' && ctx.areas.length > 1 && nearest ? nearest.label || null : null,
    keyword: ctx.tier === 'pro' && !ctx.trade && ctx.keywords.length > 0 ? keywordHit({ title: s.title, summary: s.summary }, ctx.keywords) : null,
  };
}

/** Pro keyword watches of the area row, as the matcher reads them (none on Solo). */
export function memberKeywords(a: MemberArea | undefined, tier: Tier): string[] {
  return parseKeywords(a?.keywords).slice(0, PLAN_LIMITS[tier].keywords);
}

const STILL_OPEN_SELECT = 'id, status, signal:holler_signals(id, title, source, url, expires_at, subtype:data->>subtype, dueDate:data->>dueDate)';
const STILL_OPEN_DAYS = 45;

/**
 * Bids from this member's earlier alerts that are still open: matches already notified, kept or saved (status new or saved), created in the
 * last 45 days, whose record is a bid with a due date ahead. dropHiddenBids applies the same bid switches and closing rule as the email.
 * One read of at most 200 rows. Any failure: none.
 */
export async function readStillOpen(db: DataDb, userId: string, now: Date): Promise<StillOpenBid[]> {
  try {
    const since = new Date(now.getTime() - STILL_OPEN_DAYS * 86_400_000).toISOString();
    const { data, error } = await (db.from('holler_matches') as Q<Array<{ id: number; signal: unknown }>>)
      .select(STILL_OPEN_SELECT)
      .eq('user_id', userId)
      .eq('notified', true)
      .in('status', ['new', 'saved'])
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error || !Array.isArray(data)) return [];
    const rows = dropHiddenBids(data, undefined, now.getTime());
    const seen = new Set<number>();
    const out: StillOpenBid[] = [];
    for (const m of rows) {
      const s = (Array.isArray(m.signal) ? m.signal[0] : m.signal) as Record<string, unknown> | null;
      if (!s || typeof s.id !== 'number' || seen.has(s.id)) continue;
      const bid = s.subtype === 'bid' || isBidSignal(s as Parameters<typeof isBidSignal>[0]);
      if (!bid) continue;
      const due = str(s.dueDate) ?? str(s.expires_at);
      if (!due || Date.parse(due.length === 10 ? `${due}T23:59:59Z` : due) <= now.getTime()) continue;
      seen.add(s.id);
      out.push({ title: str(s.title) ?? '', source: str(s.source), dueDate: str(s.dueDate), expiresAt: str(s.expires_at), matchId: typeof m.id === 'number' ? m.id : null, sourceUrl: str(s.url) });
    }
    return out.filter((b) => b.title);
  } catch {
    return [];
  }
}

/** Members who chose "recap only" (holler_profiles.alert_mode, migration 0045). Before 0045 the read fails: nobody. Never throws. */
export async function readRecapOnly(db: DataDb, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    for (const part of chunk(ids)) {
      const { data, error } = await (db.from('holler_profiles') as Q<Array<{ user_id?: unknown; alert_mode?: unknown }>>).select('user_id, alert_mode').in('user_id', part);
      if (error) return new Set();
      for (const r of data ?? []) if (r && typeof r.user_id === 'string' && r.alert_mode === 'recap_only') out.add(r.user_id);
    }
  } catch {
    return new Set();
  }
  return out;
}
