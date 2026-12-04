import { switchOn } from '@/lib/build-switches';

/**
 * Round 47: the request portal v2 switches. Each is off unless "1", "true", "on" or "yes" (any case). Server only: every reader is a server
 * component, a route handler or a server module, and the browser gets the answer as a prop, so none of them is in INLINED_SWITCHES.
 * Pages that are prerendered (/request, the trade, city and home pages) follow a change at the next deployment.
 *
 * - HOLLER_REQUESTS_V2: the honest "who will see it" line on the form (with GET /api/requests/count), the resident status page, the
 *   Spanish /es/request, the "Need this done?" block on trade, city and home pages, and the resident card first in the member feed and
 *   alert email. Needs migration 0047.
 * - HOLLER_REQUEST_ROUTING: a confirmed request that matched no member goes into the owner queue (/app/owner/requests). Needs 0047.
 * - HOLLER_REQUEST_INVITES: the owner may invite one business by email from the queue. Only with HOLLER_REQUEST_ROUTING on. Needs 0047.
 */
export function requestsV2Enabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_REQUESTS_V2);
}

export function requestRoutingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return switchOn(env.HOLLER_REQUEST_ROUTING);
}

export function requestInvitesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return requestRoutingEnabled(env) && switchOn(env.HOLLER_REQUEST_INVITES);
}
