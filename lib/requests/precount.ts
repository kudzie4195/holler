import type { SupabaseClient } from '@supabase/supabase-js';
import { lookupZip, nearestCity } from '@/lib/geo';
import { matchScope } from '@/lib/plan';
import { matchSignals, type MatchProfile } from '@/lib/signals/match';
import { loadProfiles, type StoredSignal } from '@/lib/signals/store';
import { REQUEST_SEVERITY, REQUEST_SOURCE } from './constants';
import { requestTitle } from './signal';

/**
 * Round 47 (HOLLER_REQUESTS_V2): before a resident sends a request, how many members would see it. The answer is a COUNT, never a name.
 *
 * Same logic as confirmRequest: the request's public record is built the way lib/requests/signal.ts builds it (same title, trade tag,
 * ZIP point, severity), then lib/signals/match.ts matchSignals runs it against lib/signals/store.ts loadProfiles, exactly as publish() in
 * service.ts does. So the radius, the plan limits, extra areas, work profiles and the label rules are the ones confirmRequest applies.
 * One narrowing: only members whose own trades include the asked trade are counted (a Pro keyword match that is not in the trade still
 * sees the request, but the line says "do <trade>", so it is not counted). The number is real active members, never padded.
 */

type Db = SupabaseClient;

/** The record confirmRequest would publish for this trade at this ZIP, as the matcher reads it. Null for an unknown ZIP. */
export function previewSignal(trade: string, zip: string, now: Date): StoredSignal | null {
  const place = lookupZip(zip);
  if (!place) return null;
  return {
    id: 0,
    source: REQUEST_SOURCE,
    kind: 'ask',
    external_id: 'req_preview',
    title: requestTitle(place.city, trade),
    summary: null,
    categories: [trade],
    lat: place.lat,
    lon: place.lon,
    state: place.state,
    severity: REQUEST_SEVERITY,
    occurred_at: now.toISOString(),
    place_slug: nearestCity(place.lat, place.lon, 40)?.slug ?? null,
    data: {},
  };
}

/** Members (distinct) that matchSignals matches to the record AND that do the trade. Pure, for tests. */
export function countFromProfiles(signal: StoredSignal, trade: string, profiles: MatchProfile[], now: Date): number {
  const byId = new Map(profiles.map((p) => [p.user_id, p]));
  const users = new Set<string>();
  for (const m of matchSignals([signal], profiles, undefined, now)) {
    const p = byId.get(m.user_id);
    if (p && matchScope(p).categories.includes(trade)) users.add(m.user_id);
  }
  return users.size;
}

/** Profiles are read at most once per PROFILE_TTL_MS per server instance (the read pages through every member). */
export const PROFILE_TTL_MS = 5 * 60_000;
let cache: { at: number; profiles: MatchProfile[] } | null = null;

/** For tests. */
export function clearPrecountCache(): void {
  cache = null;
}

/** The count, or null for an unknown ZIP. Throws when the profiles cannot be read (the route answers "could not check"). */
export async function countMembersFor(db: Db, trade: string, zip: string, now: Date = new Date(), load: typeof loadProfiles = loadProfiles): Promise<number | null> {
  const signal = previewSignal(trade, zip, now);
  if (!signal) return null;
  if (!cache || now.getTime() - cache.at > PROFILE_TTL_MS || now.getTime() < cache.at) cache = { at: now.getTime(), profiles: await load(db, now) };
  return countFromProfiles(signal, trade, cache.profiles, now);
}

/**
 * Round 47 review P2-3: the answer is a band, never an exact count above 1. Bands: none (0), one (1), few (2 to 5), many (more than 5).
 * Why: a ZIP sweep for a rare trade can only learn where the answer changes. An exact count would show every step (2 to 3 to 4) and so
 * trace each member's match circle; the band shows only the 0 to 1, 1 to 2 and 5 to 6 steps. "None" and "1" stay exact because the form
 * must say honestly when nobody, or a single business, will see the request. The circle's centre is the member's profile ZIP point
 * (ZIP-centroid precision, coarser than the block-level rule), and the API is limited per IP (IPv6 by /64) and site-wide per hour.
 */
export type CountBand = 'none' | 'one' | 'few' | 'many';

export function countBand(n: number): CountBand {
  if (n <= 0) return 'none';
  if (n === 1) return 'one';
  return n <= 5 ? 'few' : 'many';
}

/** The rate-limit key for an address: IPv4 as it is, IPv6 cut to its /64 (one home or one cloud host holds a whole /64). */
export function ipBucket(ip: string): string {
  const v = (ip ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!v.includes(':')) return v;
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(v)) return v.slice(7);
  const [head, tail = ''] = v.split('::');
  const h = head ? head.split(':') : [];
  const tl = v.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = v.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - tl.length)).fill('0'), ...tl] : h;
  return `${groups.slice(0, 4).map((g) => (g || '0').replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
