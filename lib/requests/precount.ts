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
