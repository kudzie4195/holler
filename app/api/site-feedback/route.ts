import { connection } from 'next/server';
import { hit } from '@/lib/auth/ratelimit';
import { clientIp } from '@/lib/auth/limits';
import { originAllowed } from '@/lib/auth/origin';
import { siteUrl } from '@/lib/env';
import { feedbackPostAnswer, signedInMember } from '@/lib/site-feedback/page-route';
import { feedbackWidgetEnabled } from '@/lib/site-feedback/switch';
import { submitFeedback } from '@/lib/site-feedback/service';
import { issueFormToken } from '@/lib/site-feedback/token';
import { feedbackWords } from '@/lib/site-feedback/words';
import type { FeedbackError } from '@/lib/site-feedback/model';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Round 49: the site feedback form (HOLLER_FEEDBACK_WIDGET; off, both methods answer 404 like an unknown path).
 *   GET ?lang=en|es -> { t, member, words }: for the dialog when it opens: a signed form time token, whether the visitor is a signed-in
 *        member (then no email field, on any page), and the form's words and trade list (so pages do not carry them).
 *   POST application/json (the dialog)            -> { ok: true } or { ok: false, error }.
 *   POST application/x-www-form-urlencoded (the /feedback page, no JavaScript) -> an HTML page: "thank you", or the form again
 *        with the answers kept and the problem named (lib/site-feedback/page-route.ts), in the form's language.
 * Same-origin when the browser says where it came from (lib/auth/origin.ts, as POST /api/interest). A signed-in member with a Holler profile
 * is linked by user id; anyone else is signed out. The IP is used only by the rate limiter. Never returns stored data.
 */
const HEADERS = { 'cache-control': 'no-store' };

function notFound(): Response {
  return new Response('Not found', { status: 404, headers: HEADERS });
}

const STATUS: Record<string, number> = { empty: 400, email: 400, message: 400, fast: 400, limited: 429, failed: 503 };

export async function GET(req: Request) {
  await connection(); // per request: a fresh token, and the switch read now, never at build
  if (!feedbackWidgetEnabled()) return notFound();
  const lang = new URL(req.url).searchParams.get('lang') === 'es' ? 'es' : 'en';
  const member = !!(await signedInMember());
  return Response.json({ t: issueFormToken(Date.now()), member, words: feedbackWords(lang) }, { headers: HEADERS });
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

  let code: 'ok' | FeedbackError;
  let user: { id: string } | null = null;
  try {
    // As POST /api/interest: only a member with a Holler profile is a member here (Settings > Delete account removes their rows).
    user = await signedInMember();
    // The database client is made only when the answers passed every check (a refused answer never needs it).
    let db: ReturnType<typeof createAdminClient> | null = null;
    const admin = () => (db ??= createAdminClient());
    const res = await submitFeedback(
      { db: { from: (t: string) => (admin() as unknown as Parameters<typeof submitFeedback>[0]['db']).from(t) }, hit: (limits) => hit(limits, admin()) },
      { fields, userId: user?.id ?? null, ip: clientIp(req), now: Date.now() },
    );
    code = res.code;
  } catch {
    code = 'failed';
  }

  if (form) return feedbackPostAnswer({ lang: fields.lang === 'es' ? 'es' : 'en', code, member: !!user, fields });
  if (code === 'ok') return Response.json({ ok: true }, { headers: HEADERS });
  return Response.json({ ok: false, error: code }, { status: STATUS[code] ?? 400, headers: HEADERS });
}
