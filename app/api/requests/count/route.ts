import { clientIp, LIMITS } from '@/lib/auth/limits';
import { hit } from '@/lib/auth/ratelimit';
import { countBand, countMembersFor, ipBucket } from '@/lib/requests/precount';
import { isRequestTrade } from '@/lib/requests/trades';
import { requestsV2Enabled } from '@/lib/requests/v2-switch';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * GET /api/requests/count?trade=roofing&zip=30301 (round 47, HOLLER_REQUESTS_V2): how many members on Holler do this trade near this
 * ZIP, by the same matching confirmRequest uses (lib/requests/precount.ts). Answers a band only ('none', 'one', 'few' = 2 to 5,
 * 'many' = more than 5; precount.ts countBand says why), never a name, an id, a distance or an exact count above 1.
 * Limited per IP, IPv6 by /64 (LIMITS.requestCountIp), and site-wide per hour (LIMITS.requestCountGlobal). Switch off: 404.
 */
const NO_STORE = { 'cache-control': 'no-store' };

export async function GET(req: Request) {
  if (!requestsV2Enabled()) return new Response('Not found', { status: 404, headers: NO_STORE });
  const url = new URL(req.url);
  const trade = (url.searchParams.get('trade') ?? '').trim();
  const zip = (url.searchParams.get('zip') ?? '').trim();
  if (!/^\d{5}$/.test(zip) || !isRequestTrade(trade)) return Response.json({ ok: false, code: 'invalid' }, { status: 400, headers: NO_STORE });
  try {
    const db = createAdminClient();
    const limited = await hit([LIMITS.requestCountIp(ipBucket(clientIp(req))), LIMITS.requestCountGlobal()], db);
    if (limited === 'limited') return Response.json({ ok: false, code: 'limited' }, { status: 429, headers: { ...NO_STORE, 'retry-after': '3600' } });
    if (limited === 'error') return Response.json({ ok: false, code: 'unavailable' }, { status: 503, headers: NO_STORE });
    const count = await countMembersFor(db, trade, zip);
    if (count === null) return Response.json({ ok: false, code: 'unknown_zip' }, { status: 400, headers: NO_STORE });
    return Response.json({ ok: true, band: countBand(count) }, { headers: NO_STORE });
  } catch {
    return Response.json({ ok: false, code: 'unavailable' }, { status: 503, headers: NO_STORE });
  }
}
