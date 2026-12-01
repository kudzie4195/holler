import { createAdminClient } from '@/lib/supabase/admin';
import { env } from '@/lib/env';
import { isBearerAuthorized } from '@/lib/email/cron-auth';
import { checkLogEnabled } from '@/lib/check/log-switch';
import { loadCheckLogReport } from '@/lib/check/log-report';

export const maxDuration = 60;

/**
 * GET /api/admin/check-log (Authorization: Bearer CRON_SECRET). Owner only (round 38): what /check answered in the last 7 and 30 days, by
 * verdict, and the 20 trade and ZIP pairs asked most often that were not live (lib/check/log-report.ts). Bearer only like every admin route:
 * a ?key= query is refused (401). Counts only: no visitor is stored, so none can be shown. While HOLLER_CHECK_LOG_ENABLED is off the route
 * answers { enabled: false } and reads nothing. A failed section is `readable: false`, never a zero.
 */
export async function GET(req: Request) {
  if (!isBearerAuthorized(req, env.CRON_SECRET)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
  if (!checkLogEnabled()) return Response.json({ enabled: false }, { headers });
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return Response.json({ error: 'not_configured' }, { status: 503, headers });
  }
  return Response.json({ enabled: true, ...(await loadCheckLogReport(admin, new Date())) }, { headers });
}
