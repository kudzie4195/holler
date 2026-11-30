import 'server-only';
import { ownerGate, type OwnerGate } from '@/lib/signals/manual-bids/owner';
import { ownerServiceDeps } from '@/lib/signals/manual-bids/deps';
import type { ServiceDeps } from '@/lib/signals/manual-bids/service';
import { bidInboxEnabled } from './flag';

/**
 * The owner gate of the bid inbox page and actions (round 37): the owner gate of the hand-added bids (HOLLER_MANUAL_BIDS_ENABLED on, the
 * signed-in user's id, asked of the Auth server, equal to HOLLER_OWNER_USER_ID) AND HOLLER_BID_INBOX_ENABLED on. Every page render and
 * every action calls it again on the server; the proxy applies the owner part first so anyone else gets a real 404.
 */
export async function inboxGate(): Promise<OwnerGate> {
  const g = await ownerGate();
  if (!g.ok) return g;
  return bidInboxEnabled() ? g : { ok: false, reason: 'off' };
}

/** The quick-add dependencies with the inbox gate: publishing a draft goes through exactly the quick-add path (preview, confirm key, publish). */
export function inboxServiceDeps(): ServiceDeps {
  return { ...ownerServiceDeps(), gate: inboxGate };
}
