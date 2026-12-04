import type { SupabaseClient } from '@supabase/supabase-js';
import { builderKey, builderName } from '@/lib/builders/active';
import { haversineMi } from '@/lib/geo';
import { carriedTrades } from '@/lib/signals/permit-routing';
import { SUGGEST_DAYS, SUGGEST_RADIUS_MI } from './constants';

/**
 * Round 47 (HOLLER_REQUEST_ROUTING): businesses the owner might invite for a request that matched no member. Only data Holler already
 * holds: the contractor named on recent building permits (holler_signal_contacts, role 'contractor') within SUGGEST_RADIUS_MI miles of
 * the request's ZIP point, in the last SUGGEST_DAYS days, on permits the asked trade sees (lib/signals/permit-routing.ts carriedTrades,
 * the matcher's own rule: the permit's tags plus the trades downstream of its permit type).
 *
 * Business names only: each name passes the contractor business-name rule (lib/builders/active.ts builderName, the round 18 rule that
 * refuses private persons). No phone, no address, no email is read or returned.
 * Ranking is transparent and stated on the page: newest permit in the trade nearby first, then the number of such permits, then name.
 * Never throws: any failure gives an empty list.
 */

type Db = SupabaseClient;

export interface Suggestion {
  name: string;
  /** Permits in the trade near the request in the window. */
  permits: number;
  /** ISO time of the newest one. */
  newest: string;
  /** "City, ST" where most of them were filed, or null. */
  place: string | null;
}

export interface PermitRow {
  id: number;
  source: string | null;
  kind: string | null;
  title: string | null;
  summary: string | null;
  categories: string[] | null;
  lat: number | null;
  lon: number | null;
  city: string | null;
  state: string | null;
  occurred_at: string;
  subtype?: string | null;
}

export interface ContactRow {
  signal_id: number;
  role: string | null;
  name: string | null;
}

export const MAX_SUGGESTIONS = 8;
const MAX_PERMITS = 2000;
const PAGE = 1000;
const ID_CHUNK = 150;
const DAY_MS = 86_400_000;

/** Pure ranking, for tests: permits already cut to the area are filtered to the trade, joined to their contractors and grouped. */
export function rankSuggestions(
  point: { lat: number; lon: number },
  trade: string,
  permits: readonly PermitRow[],
  contacts: readonly ContactRow[],
  now: Date,
  radiusMi: number = SUGGEST_RADIUS_MI,
): Suggestion[] {
  const cutoff = now.getTime() - SUGGEST_DAYS * DAY_MS;
  const inTrade = new Map<number, PermitRow>();
  for (const p of permits) {
    if (typeof p.lat !== 'number' || typeof p.lon !== 'number') continue;
    const ms = Date.parse(p.occurred_at);
    if (!Number.isFinite(ms) || ms < cutoff || ms > now.getTime() + DAY_MS) continue;
    if (haversineMi(point.lat, point.lon, p.lat, p.lon) > radiusMi) continue;
    if (!carriedTrades({ source: p.source, kind: p.kind ?? 'permit', subtype: p.subtype ?? null, title: p.title, summary: p.summary }, p.categories).includes(trade)) continue;
    inTrade.set(p.id, p);
  }
  const groups = new Map<string, { names: Map<string, number>; permits: Set<number>; newest: number; places: Map<string, number> }>();
  for (const c of contacts) {
    if (!c || c.role !== 'contractor') continue;
    const p = inTrade.get(c.signal_id);
    if (!p) continue;
    const name = builderName(c.name);
    if (!name) continue;
    const key = builderKey(name);
    if (!key) continue;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { names: new Map(), permits: new Set(), newest: 0, places: new Map() }));
    g.names.set(name, (g.names.get(name) ?? 0) + 1);
    if (!g.permits.has(p.id)) {
      g.permits.add(p.id);
      g.newest = Math.max(g.newest, Date.parse(p.occurred_at));
      const place = [p.city, p.state].filter(Boolean).join(', ');
      if (place) g.places.set(place, (g.places.get(place) ?? 0) + 1);
    }
  }
  const caps = (x: string) => /\p{L}/u.test(x) && x === x.toUpperCase();
  // Most used spelling first; on a tie the one that is not all capitals, then alphabetical.
  const top = (m: Map<string, number>): string | null =>
    [...m.entries()].sort((a, b) => b[1] - a[1] || Number(caps(a[0])) - Number(caps(b[0])) || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
  return [...groups.values()]
    .map((g) => ({ name: top(g.names) as string, permits: g.permits.size, newest: new Date(g.newest).toISOString(), place: top(g.places) }))
    .sort((a, b) => (a.newest < b.newest ? 1 : a.newest > b.newest ? -1 : 0) || b.permits - a.permits || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, MAX_SUGGESTIONS);
}

/** Reads the permits around the point (a coarse box, newest first, capped) and their contractors, then ranks them. */
export async function loadSuggestions(db: Db, point: { lat: number | null; lon: number | null }, trade: string, now: Date = new Date()): Promise<Suggestion[]> {
  try {
    if (typeof point.lat !== 'number' || typeof point.lon !== 'number') return [];
    const lat = point.lat;
    const lon = point.lon;
    const dLat = SUGGEST_RADIUS_MI / 69;
    const dLon = SUGGEST_RADIUS_MI / (69 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
    const cutoff = new Date(now.getTime() - SUGGEST_DAYS * DAY_MS).toISOString();
    const permits: PermitRow[] = [];
    for (let from = 0; from < MAX_PERMITS; from += PAGE) {
      const { data, error } = await db
        .from('holler_signals')
        .select('id, source, kind, title, summary, categories, lat, lon, city, state, occurred_at, subtype:data->>subtype')
        .eq('kind', 'permit')
        .gte('occurred_at', cutoff)
        .gte('lat', lat - dLat)
        .lte('lat', lat + dLat)
        .gte('lon', lon - dLon)
        .lte('lon', lon + dLon)
        .order('occurred_at', { ascending: false })
        .range(from, from + PAGE - 1);
      if (error || !Array.isArray(data)) return [];
      permits.push(...(data as PermitRow[]));
      if (data.length < PAGE) break;
    }
    if (permits.length === 0) return [];
    const ids = permits.map((p) => p.id);
    const contacts: ContactRow[] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const { data, error } = await db.from('holler_signal_contacts').select('signal_id, role, name').in('signal_id', ids.slice(i, i + ID_CHUNK)).eq('role', 'contractor');
      if (error || !Array.isArray(data)) return [];
      contacts.push(...(data as ContactRow[]));
    }
    return rankSuggestions({ lat, lon }, trade, permits, contacts, now);
  } catch {
    return [];
  }
}
