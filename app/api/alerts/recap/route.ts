import { createAdminClient } from '@/lib/supabase/admin';
import { env } from '@/lib/env';
import { htmlPage } from '@/lib/email/html-page';
import { profileLanguageReader, unsubscribeLang } from '@/lib/email/unsub-lang';
import { weeklyRecapEnabled } from '@/lib/email/alert-switches';
import { isModeAction, isRecapAction, verifyRecapToken, type RecapAction } from '@/lib/email/recap-token';
import { t, type DictKey, type Lang } from '@/lib/i18n';

/**
 * Round 40 (HOLLER_WEEKLY_RECAP): the one-tap links in the Monday recap (lib/email/weekly-recap.ts).
 *  - ?a=job | quote | not_yet: the member's answer to "Did any alert turn into work last week?", saved to holler_recap_feedback (one row
 *    per member and week; a second answer replaces the first).
 *  - ?a=recap_only | instant: holler_profiles.alert_mode ('recap_only' or null).
 * The signed token (lib/email/recap-token.ts) is the authorization: it names the member, the action and an expiry, so no session is needed.
 * GET never writes (mail scanners open every link): it shows a confirm page whose button POSTs back here. Off: 404, nothing read.
 * Before migration 0045 the write fails and the page says nothing was saved. No tracking of any kind: no IP, user agent or time beyond the
 * row's created_at is stored.
 */

const only = (lang: Lang) => (lang === 'en' ? {} : { lang });
const NOT_FOUND = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });

const ANSWER_KEY: Record<'job' | 'quote' | 'not_yet', DictKey> = { job: 'recap.fb.job', quote: 'recap.fb.quote', not_yet: 'recap.fb.not_yet' };

function read(req: Request, form?: FormData | null): { token: string; action: RecapAction | null } {
  const url = new URL(req.url);
  const tok = form?.get('t');
  const act = form?.get('a') ?? url.searchParams.get('a');
  return { token: typeof tok === 'string' && tok ? tok : (url.searchParams.get('t') ?? ''), action: isRecapAction(act) ? act : null };
}

function verify(token: string, action: RecapAction | null): { userId: string; weekOf: string } | null {
  if (!action || !env.CRON_SECRET) return null;
  return verifyRecapToken(token, action, env.CRON_SECRET);
}

function langFor(req: Request, userId: string | null, form?: FormData | null): Promise<Lang> {
  return unsubscribeLang(req, form === undefined ? userId : null, (id) => profileLanguageReader(createAdminClient())(id), form);
}

const invalid = (lang: Lang) => htmlPage(t(lang, 'page.verify.invalid_h'), t(lang, 'recap.page.invalid_p'), { status: 400, links: [{ href: '/app/settings', label: t(lang, 'unsub.settings') }], ...only(lang) });

export async function GET(req: Request) {
  if (!weeklyRecapEnabled()) return NOT_FOUND();
  const { token, action } = read(req);
  const ok = verify(token, action);
  const lang = await langFor(req, ok?.userId ?? null);
  if (!ok || !action) return invalid(lang);
  const fields: Record<string, string> = { t: token, a: action, ...(lang === 'en' ? {} : { l: lang }) };
  const form = { action: '/api/alerts/recap', fields };
  if (isModeAction(action)) {
    const k = action === 'recap_only' ? 'only' : 'all';
    return htmlPage(t(lang, `recap.page.${k}_h` as DictKey), t(lang, `recap.page.${k}_p` as DictKey), { form: { ...form, button: t(lang, `recap.page.${k}_button` as DictKey) }, links: [{ href: '/app/settings', label: t(lang, 'unsub.settings') }], ...only(lang) });
  }
  return htmlPage(t(lang, 'recap.page.confirm_h'), t(lang, 'recap.page.confirm_p', { answer: t(lang, ANSWER_KEY[action]) }), { form: { ...form, button: t(lang, 'recap.page.button') }, ...only(lang) });
}

export async function POST(req: Request) {
  if (!weeklyRecapEnabled()) return NOT_FOUND();
  const form = await req.formData().catch(() => null);
  const { token, action } = read(req, form);
  const ok = verify(token, action);
  const lang = await langFor(req, ok?.userId ?? null, form ?? null);
  if (!ok || !action) return invalid(lang);
  const notReady = () => htmlPage(t(lang, 'page.error_h'), t(lang, 'recap.page.not_ready_p'), { status: 503, ...only(lang) });
  try {
    const db = createAdminClient();
    if (isModeAction(action)) {
      const { error } = await db.from('holler_profiles').update({ alert_mode: action === 'recap_only' ? 'recap_only' : null }).eq('user_id', ok.userId);
      if (error) return notReady();
      const k = action === 'recap_only' ? 'only' : 'all';
      return htmlPage(t(lang, `recap.page.${k}_h` as DictKey), t(lang, `recap.page.${k}_done` as DictKey), { links: [{ href: '/app/settings', label: t(lang, 'unsub.settings') }], ...only(lang) });
    }
    const { error } = await db.from('holler_recap_feedback').upsert({ user_id: ok.userId, week_of: ok.weekOf, answer: action }, { onConflict: 'user_id,week_of' });
    if (error) return notReady();
  } catch {
    return notReady();
  }
  return htmlPage(t(lang, 'recap.page.done_h'), t(lang, 'recap.page.done_p'), { links: [{ href: '/app', label: t(lang, 'email.open_feed') }], ...only(lang) });
}
