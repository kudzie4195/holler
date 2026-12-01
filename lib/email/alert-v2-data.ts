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
import { holdOf } from '@/lib/signals/alert-gate';
import { DEADLINE_SELECT, deadlineOf, demoteExpired, isAlertLabel, labelForMember, recordLabelInput } from '@/lib/signals/lead-rules';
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
  not(c: string, op: string, v: null): Q<T>;
  range(a: number, b: number): Res<T>;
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

const STILL_OPEN_SELECT = `id, status, alert_hold, signal:holler_signals(id, title, summary, kind, source, url, expires_at, state, lat, lon, severity, categories, subtype:data->>subtype, ${DEADLINE_SELECT})`;
const STILL_OPEN_DAYS = 45;

/**
 * Bids from this member's earlier alert EMAILS that are still open. A match is notified = true also when it was never emailed (a held or
 * feed-only match, a member who was not entitled, a recap-only member: review P2-2), so a row counts only when all of these hold:
 *  - notified, kept or saved (status new or saved), created in the last 45 days, the record a bid with a due date ahead (dropHiddenBids
 *    applies the email's bid switches and closing rule);
 *  - no alert_hold (a held match is feed only, never emailed);
 *  - its label for this member's plan-limited trades is an alert label (Act now or Coming soon), as the digest decides what it emails;
 *  - holler_alert_log has emailed_at for it (lib/moat/log.ts markAlertsEmailed stamps it after each alert email). One read of at most 200
 *    signal ids. When that read fails (table missing, network) the first three rules alone decide.
 * Any other failure: none.
 */
export async function readStillOpen(db: DataDb, userId: string, now: Date, trades: readonly string[] = []): Promise<StillOpenBid[]> {
  try {
    const since = new Date(now.getTime() - STILL_OPEN_DAYS * 86_400_000).toISOString();
    const { data, error } = await (db.from('holler_matches') as Q<Array<{ id: number; alert_hold?: unknown; signal: unknown }>>)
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
    const out: Array<StillOpenBid & { signalId: number }> = [];
    for (const m of rows) {
      if (holdOf(m)) continue;
      const s = (Array.isArray(m.signal) ? m.signal[0] : m.signal) as Record<string, unknown> | null;
      if (!s || typeof s.id !== 'number' || seen.has(s.id)) continue;
      const bid = s.subtype === 'bid' || isBidSignal(s as Parameters<typeof isBidSignal>[0]);
      if (!bid) continue;
      const sig = s as Parameters<typeof recordLabelInput>[0] & { categories?: string[] | null } & Parameters<typeof deadlineOf>[0];
      const label = demoteExpired(labelForMember({ ...recordLabelInput(sig), categories: sig.categories ?? null }, trades), deadlineOf(sig), now.getTime());
      if (!isAlertLabel(label)) continue;
      const due = str(s.dueDate) ?? str(s.expires_at);
      if (!due || Date.parse(due.length === 10 ? `${due}T23:59:59Z` : due) <= now.getTime()) continue;
      seen.add(s.id);
      out.push({ signalId: s.id, title: str(s.title) ?? '', source: str(s.source), dueDate: str(s.dueDate), expiresAt: str(s.expires_at), matchId: typeof m.id === 'number' ? m.id : null, sourceUrl: str(s.url) });
    }
    if (out.length === 0) return [];
    const emailed = await readEmailedSignals(db, userId, out.map((b) => b.signalId));
    return out.filter((b) => b.title && (emailed === null || emailed.has(b.signalId))).map((b) => ({ title: b.title, source: b.source, dueDate: b.dueDate, expiresAt: b.expiresAt, matchId: b.matchId, sourceUrl: b.sourceUrl }));
  } catch {
    return [];
  }
}

/** The signal ids of this member's alert log rows that were emailed (holler_alert_log.emailed_at, migration 0015). Null when the read failed. */
async function readEmailedSignals(db: DataDb, userId: string, signalIds: number[]): Promise<Set<number> | null> {
  try {
    const { data, error } = await (db.from('holler_alert_log') as Q<Array<{ signal_id?: unknown }>>)
      .select('signal_id')
      .eq('user_id', userId)
      .in('signal_id', signalIds.slice(0, 200))
      .not('emailed_at', 'is', null)
      .limit(1000);
    if (error || !Array.isArray(data)) return null;
    return new Set(data.map((r) => r.signal_id).filter((n): n is number => typeof n === 'number'));
  } catch {
    return null;
  }
}

/**
 * Every member who chose "recap only" (all of them, not only this run's): the quiet-week email must skip them (review P2-3: their matches
 * are marked without an email, so the quiet-week line "none of them was strong enough to send as an alert" would be false). At most 5000
 * ids. Before 0045, or on any failure: none.
 */
export async function readAllRecapOnly(db: DataDb): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    for (let page = 0; page < 5; page++) {
      const { data, error } = await (db.from('holler_profiles') as Q<Array<{ user_id?: unknown }>>)
        .select('user_id')
        .eq('alert_mode', 'recap_only')
        .order('user_id', { ascending: true })
        .range(page * 1000, page * 1000 + 999);
      if (error || !Array.isArray(data)) return out;
      for (const r of data) if (typeof r.user_id === 'string') out.add(r.user_id);
      if (data.length < 1000) break;
    }
  } catch {
    return out;
  }
  return out;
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
