import { hit } from '@/lib/auth/ratelimit';
import { clientIp } from '@/lib/auth/limits';
import { originAllowed } from '@/lib/auth/origin';
import { getProfile, getUser } from '@/lib/auth/session';
import { siteUrl } from '@/lib/env';
import { FEEDBACK_PATH, FEEDBACK_PATH_ES, feedbackWidgetEnabled } from '@/lib/site-feedback/switch';
import { submitFeedback } from '@/lib/site-feedback/service';
import { issueFormToken } from '@/lib/site-feedback/token';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Round 49: the site feedback form (HOLLER_FEEDBACK_WIDGET; off, both methods answer 404 like an unknown path).
 *   GET  -> { t }: a signed form time token for the dialog (the /feedback page puts one in its own form).
 *   POST application/json (the dialog)            -> { ok: true } or { ok: false, error }.
 *   POST application/x-www-form-urlencoded (the /feedback page, no JavaScript) -> 303 to /feedback?sent=1 or ?error=<code>
 *        (/es/feedback for a Spanish form).
 * Same-origin when the browser says where it came from (lib/auth/origin.ts, as POST /api/interest). A signed-in member with a Holler profile
 * is linked by user id; anyone else is signed out. The IP is used only by the rate limiter. Never returns stored data.
 */
const HEADERS = { 'cache-control': 'no-store' };

function notFound(): Response {
  return new Response('Not found', { status: 404, headers: HEADERS });
}

const STATUS: Record<string, number> = { empty: 400, email: 400, message: 400, fast: 400, limited: 429, failed: 503 };

export async function GET() {
  if (!feedbackWidgetEnabled()) return notFound();
  return Response.json({ t: issueFormToken(Date.now()) }, { headers: HEADERS });
}

export async function POST(req: Request) {
  if (!feedbackWidgetEnabled()) return notFound();
  const type = req.headers.get('content-type') ?? '';
  const json = type.includes('application/json');
  const form = type.includes('application/x-www-form-urlencoded');
  if (!json && !form) return Response.json({ ok: false, error: 'unsupported' }, { status: 415, headers: HEADERS });
  if (!originAllowed(req, siteUrl)) return Response.json({ ok: false, error: 'forbidden' }, { status: 403, headers: HEADERS });

  let fields: Record<string, unknown> = {};
  try {
    if (json) {
      const body = (await req.json()) as unknown;
      if (body && typeof body === 'object' && !Array.isArray(body)) fields = body as Record<string, unknown>;
    } else {
      fields = Object.fromEntries(new URLSearchParams((await req.text()).slice(0, 20_000)));
    }
  } catch {
    fields = {};
  }

  let code: string;
  try {
    const authed = await getUser();
    // As POST /api/interest: only a member with a Holler profile is a member here (Settings > Delete account removes their rows).
    const user = authed && (await getProfile(authed.id)) ? authed : null;
    const db = createAdminClient();
    const res = await submitFeedback(
      { db: db as unknown as Parameters<typeof submitFeedback>[0]['db'], hit: (limits) => hit(limits, db) },
      { fields, userId: user?.id ?? null, ip: clientIp(req), now: Date.now() },
    );
    code = res.code;
  } catch {
    code = 'failed';
  }

  if (form) {
    const target = new URL(fields.lang === 'es' ? FEEDBACK_PATH_ES : FEEDBACK_PATH, req.url);
    if (code === 'ok') target.searchParams.set('sent', '1');
    else target.searchParams.set('error', code);
    return new Response(null, { status: 303, headers: { ...HEADERS, location: target.pathname + target.search } });
  }
  if (code === 'ok') return Response.json({ ok: true }, { headers: HEADERS });
  return Response.json({ ok: false, error: code }, { status: STATUS[code] ?? 400, headers: HEADERS });
}
