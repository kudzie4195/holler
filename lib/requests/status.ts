import type { SupabaseClient } from '@supabase/supabase-js';
import { parseLang, type Lang } from '@/lib/i18n';
import { cleanBusinessName } from '@/lib/email/request-emails';
import { DAY_MS } from './constants';
import { hashToken, isTokenShape, linkToken } from './tokens';
import { isOpen, type RequestRow } from './service';

/**
 * Round 47 (HOLLER_REQUESTS_V2): what the resident's private status page shows. Found by the hash of the status token (domain prefix
 * 'holler-request:status:', like the close token), so the link works only for the person it was emailed to.
 *
 * Replies are relayed by email and their text is never stored (migration 0005), so the page shows how many businesses replied and their
 * names and cities only, and says the replies are in the resident's email. Never returns the resident's email address.
 */

type Db = SupabaseClient;

export type ShownStatus = 'pending' | 'open' | 'closed';

export interface StatusView {
  lang: Lang;
  status: ShownStatus;
  trade: string;
  city: string | null;
  state: string | null;
  zip: string;
  /** Whole days until it closes (0 on its last day), only while open. */
  daysLeft: number | null;
  /** The filtered description businesses see. Null once the request ended (it is wiped then). */
  summary: string | null;
  /** Members it was matched to when it went live (null: not known). */
  matched: number | null;
  /** In the owner queue (HOLLER_REQUEST_ROUTING): Holler is looking for a business. */
  routed: boolean;
  replies: { name: string; place: string | null }[];
  /** Close and remove link tokens for the two buttons (derived from the request id, never stored). Null when it already ended. */
  closeToken: string | null;
  removeToken: string | null;
}

interface StatusRow extends Pick<RequestRow, 'id' | 'status' | 'trade' | 'zip' | 'city' | 'state' | 'public_summary' | 'email' | 'expires_at'> {
  lang: string | null;
  matched_members: number | null;
  route_state: string | null;
}

/** Shown status: past expiry or with the address wiped counts as closed, like everywhere else (service.ts isOpen). */
export function shownStatus(r: Pick<RequestRow, 'status' | 'expires_at' | 'email'>, now: Date): ShownStatus {
  if (r.status === 'pending') return 'pending';
  return isOpen(r, now) ? 'open' : 'closed';
}

export function daysLeftOf(expiresAt: string | null, now: Date): number | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt) - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / DAY_MS);
}

function placeOf(city: unknown, state: unknown): string | null {
  return [city, state].filter((x) => typeof x === 'string' && x.trim()).join(', ') || null;
}

/** 'invalid' for an unknown or malformed token, 'error' when the database could not be read. */
export async function loadStatus(db: Db, token: unknown, secret: string | undefined, now: Date = new Date()): Promise<StatusView | 'invalid' | 'error'> {
  if (!isTokenShape(token) || !secret) return 'invalid';
  const { data, error } = await db
    .from('holler_requests')
    .select('id, status, trade, zip, city, state, public_summary, email, expires_at, lang, matched_members, route_state')
    .eq('status_token_hash', hashToken('status', token))
    .maybeSingle();
  if (error) return 'error';
  if (!data) return 'invalid';
  const r = data as StatusRow;
  const status = shownStatus(r, now);

  const replies: StatusView['replies'] = [];
  const { data: rep } = await db.from('holler_request_replies').select('user_id, created_at').eq('request_id', r.id).order('created_at', { ascending: true });
  const ids = ((rep ?? []) as { user_id: string }[]).map((x) => x.user_id);
  if (ids.length > 0) {
    const { data: profs } = await db.from('holler_profiles').select('user_id, business_name, city, state').in('user_id', ids);
    const byId = new Map(((profs ?? []) as { user_id: string; business_name: string | null; city: string | null; state: string | null }[]).map((p) => [p.user_id, p]));
    for (const id of ids) {
      const p = byId.get(id);
      // A business that deleted its account since keeps its place in the count, without a name.
      replies.push({ name: cleanBusinessName(p?.business_name), place: p ? placeOf(p.city, p.state) : null });
    }
  }
  try {
    const { data: inv } = await db
      .from('holler_request_invites')
      .select('business_name, business_place, replied_at')
      .eq('request_id', r.id)
      .not('replied_at', 'is', null)
      .order('replied_at', { ascending: true });
    for (const i of (inv ?? []) as { business_name: string; business_place: string | null }[]) {
      replies.push({ name: cleanBusinessName(i.business_name), place: i.business_place ? cleanBusinessName(i.business_place) : null });
    }
  } catch {
    // No invite table yet: member replies only.
  }

  return {
    lang: parseLang(r.lang),
    status,
    trade: r.trade,
    city: r.city,
    state: r.state,
    zip: r.zip,
    daysLeft: status === 'open' ? daysLeftOf(r.expires_at, now) : null,
    summary: status === 'closed' ? null : r.public_summary,
    matched: typeof r.matched_members === 'number' ? r.matched_members : null,
    routed: r.route_state === 'queued',
    replies,
    closeToken: status === 'closed' ? null : linkToken('close', r.id, secret),
    removeToken: status === 'closed' ? null : linkToken('remove', r.id, secret),
  };
}
