import 'server-only';
import { getUser } from '@/lib/auth/session';
import { OWNER_USER_ID_ENV, ownerDecision, type OwnerRefusal } from '@/lib/signals/manual-bids/owner-id';
import { requestRoutingEnabled } from './v2-switch';

/**
 * Round 47: the owner gate of /app/owner/requests and its actions, the same rule as the manual bids pages (owner-id.ts): the switch is
 * on (here HOLLER_REQUEST_ROUTING) and the signed-in user's id, asked of the Auth server, equals HOLLER_OWNER_USER_ID. The proxy applies
 * the same rule first (lib/supabase/proxy.ts), so anyone else gets a real 404.
 */
export async function requestOwnerGate(): Promise<{ ok: true; userId: string } | { ok: false; reason: OwnerRefusal }> {
  if (!requestRoutingEnabled()) return { ok: false, reason: 'off' };
  const user = await getUser();
  if (!user) return { ok: false, reason: 'signed_out' };
  const d = ownerDecision({ flagOn: true, ownerId: process.env[OWNER_USER_ID_ENV], userId: user.id });
  return d === 'ok' ? { ok: true, userId: user.id } : { ok: false, reason: d };
}
