import { requestInvitesEnabled, requestsV2Enabled } from './v2-switch';

/** Round 47: pages that exist only with a request switch on. proxy.ts answers them with the site's 404 while it is off. */
export const REQUEST_V2_PATHS: readonly string[] = ['/es/request', '/es/request/sent', '/request/status', '/request/invite'];

export function requestPageAllowed(pathname: string, env: Record<string, string | undefined> = process.env): boolean {
  if (pathname === '/request/invite') return requestInvitesEnabled(env);
  return requestsV2Enabled(env);
}
