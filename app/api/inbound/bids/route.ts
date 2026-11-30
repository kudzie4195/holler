import { inboundDeps } from '@/lib/signals/bid-inbox/deps';
import { handleInbound } from '@/lib/signals/bid-inbox/inbound';

export const maxDuration = 30;

/**
 * POST /api/inbound/bids (round 37): the bid inbox webhook. Resend's `email.received` event (or a forwarder's signed JSON) turns one
 * alert e-mail into draft bids for the owner (/app/owner/bids/inbox). HOLLER_BID_INBOX_ENABLED off (the default): 404 and nothing is
 * stored. Unsigned: 401. The rules and their order are in lib/signals/bid-inbox/inbound.ts; the owner steps are in LAUNCH.md.
 */
export async function POST(req: Request) {
  return handleInbound(req, inboundDeps());
}
