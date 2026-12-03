import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { generateMessage } from '@/lib/ai/draft';
import { computeAccess } from '@/lib/auth/access';
import { hit, LIMITS } from '@/lib/auth/ratelimit';
import { originAllowed } from '@/lib/auth/origin';
import { siteUrl } from '@/lib/env';
import { langOfProfile, t, type Lang } from '@/lib/i18n';
import { actOnCardEnabled } from '@/lib/act/switch';
import { actKindOf } from '@/lib/act/next-step';
import { loadMemberContacts } from '@/lib/outreach/loader';
import { namedContact } from '@/lib/outreach/plan';
import { cleanText } from '@/lib/outreach/links';

// Round 44 (HOLLER_ACT_ON_CARD): "Copy a short message" on a permit card that names a builder. The same gates as /api/draft: JSON only,
// same origin, a signed-in member with access, the member's OWN match, the same 20-per-hour limit (the same bucket as reply drafts) and
// the same monthly AI cap (lib/ai/draft.ts generateMessage). The text is returned to the member and never stored or sent by Holler.
// Off: 404.
export const maxDuration = 30;

const Body = z.object({ matchId: z.union([z.number().int().positive(), z.string().regex(/^\d+$/).transform(Number)]) });

interface SignalRow {
  id: number;
  source: string;
  kind: string;
  subtype: string | null;
  title: string;
  summary: string | null;
  city: string | null;
  state: string | null;
}

export async function POST(req: Request) {
  if (!actOnCardEnabled()) return Response.json({ error: 'not_found' }, { status: 404 });
  if (!(req.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) {
    return Response.json({ error: 'unsupported' }, { status: 415 });
  }
  if (!originAllowed(req, siteUrl)) return Response.json({ error: 'forbidden' }, { status: 403 });
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  const user = auth?.user;
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'bad_request' }, { status: 400 });
  const matchId = parsed.data.matchId;

  const { data: match, error } = await supabase
    .from('holler_matches')
    .select('id, user_id, signal:holler_signals(id, source, kind, subtype:data->>subtype, title, summary, city, state)')
    .eq('id', matchId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) return Response.json({ error: 'lookup_failed' }, { status: 500 });
  if (!match) return Response.json({ error: 'not_found' }, { status: 404 });
  const raw = match.signal as unknown as SignalRow | SignalRow[] | null;
  const signal = Array.isArray(raw) ? raw[0] : raw;
  if (!signal) return Response.json({ error: 'not_found' }, { status: 404 });

  const { data: profile } = await supabase.from('holler_profiles').select('*').eq('user_id', user.id).maybeSingle();
  if (!profile) return Response.json({ error: 'no_profile' }, { status: 400 });
  const lang: Lang = langOfProfile(profile);
  if (computeAccess(profile).locked) return Response.json({ error: 'locked', message: t(lang, 'draft.err.locked') }, { status: 403 });

  // The builder must be named on THIS record (the loader checks the match owner and access again). A permit without one has no message.
  const admin = createAdminClient();
  let builder = '';
  try {
    const contacts = await loadMemberContacts({ db: admin, userId: user.id, signalIds: [signal.id] });
    const list = contacts.get(signal.id) ?? [];
    if (actKindOf({ ...signal, contacts: list }) === 'permit_named') builder = cleanText(namedContact(signal, list)?.name);
  } catch {
    builder = '';
  }
  if (!builder) return Response.json({ error: 'no_builder', message: t(lang, 'card.draft_err.generic') }, { status: 400 });

  // The reply drafts' limiter: 20 per hour per member across both. Fails closed if the limiter is down.
  const limited = await hit([LIMITS.draftUser(user.id)]);
  if (limited === 'limited') {
    return Response.json({ error: 'rate_limited', message: t(lang, 'draft.err.rate_limited') }, { status: 429, headers: { 'Retry-After': '3600' } });
  }
  if (limited === 'error') return Response.json({ error: 'unavailable', message: t(lang, 'draft.err.unavailable') }, { status: 503 });

  const out = await generateMessage(
    { businessName: profile.business_name, categories: profile.categories ?? [], builder, title: signal.title, city: signal.city ?? profile.city, lang },
    { db: admin },
  );
  if (!out.ok) {
    return out.reason === 'cap_reached'
      ? Response.json({ error: 'ai_paused', message: t(lang, 'draft.err.paused') }, { status: 503 })
      : Response.json({ error: 'unavailable', message: t(lang, 'draft.err.unavailable') }, { status: 503 });
  }
  return Response.json({ message: out.draft, builder });
}
