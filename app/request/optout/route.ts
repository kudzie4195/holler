import { htmlPage } from '@/lib/email/html-page';
import { t } from '@/lib/i18n';
import { optOut } from '@/lib/requests/invite-reply';
import { langFrom, tokenFrom } from '@/lib/requests/pages';
import { isTokenShape } from '@/lib/requests/tokens';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * The opt-out link in an invite email (round 47). GET shows a button (email scanners open links), POST records the address's hash in
 * holler_request_optouts: it is never emailed again. Not behind a switch on purpose: an opt-out link must keep working after the owner
 * turns the invite switches off again. Only a token from a sent invite does anything; any other link gets "This link is not active".
 */
export function GET(req: Request) {
  const url = new URL(req.url);
  const L = langFrom(url.searchParams.get('lang'));
  const token = tokenFrom(url.searchParams.get('token'));
  if (!isTokenShape(token)) return htmlPage(t(L, 'req.link.inactive_t'), t(L, 'req.invp.used_p'), { lang: L });
  return htmlPage(t(L, 'req.opt.t'), t(L, 'req.opt.p'), { lang: L, form: { action: L === 'es' ? '/request/optout?lang=es' : '/request/optout', button: t(L, 'req.opt.b'), fields: { token } } });
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const L = langFrom(url.searchParams.get('lang'));
  const form = await req.formData().catch(() => null);
  // The button posts the token in the form; a one-click opt-out (List-Unsubscribe-Post) posts to the link itself, token in the query.
  const token = tokenFrom(form?.get('token')) || tokenFrom(url.searchParams.get('token'));
  let r: Awaited<ReturnType<typeof optOut>>;
  try {
    r = await optOut(createAdminClient(), token);
  } catch {
    r = 'error';
  }
  if (r === 'done') return htmlPage(t(L, 'req.opt.done_t'), t(L, 'req.opt.done_p'), { lang: L });
  if (r === 'invalid') return htmlPage(t(L, 'req.link.inactive_t'), t(L, 'req.invp.used_p'), { lang: L });
  return htmlPage(t(L, 'req.link.error_t'), t(L, 'req.form.err.unavailable'), { lang: L, status: 503 });
}
