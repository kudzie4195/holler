import { clientIp } from '@/lib/auth/limits';
import { htmlPage } from '@/lib/email/html-page';
import { t } from '@/lib/i18n';
import { REPLY_MAX, REPLY_MIN } from '@/lib/requests/constants';
import { requestDeps } from '@/lib/requests/deps';
import { replyViaInvite, type InviteReplyCode } from '@/lib/requests/invite-reply';
import { requestInvitesEnabled } from '@/lib/requests/v2-switch';
import type { Lang } from '@/lib/i18n';

/**
 * POST /api/requests/invite-reply (round 47, HOLLER_REQUEST_INVITES): the form on /request/invite. A plain form post (no script), answered
 * with a short page in the invite's language. Every rule is in lib/requests/invite-reply.ts. Off: 404.
 */
function answer(code: InviteReplyCode, lang: Lang, token: string): Response {
  const back = token ? [{ href: `/request/invite?token=${encodeURIComponent(token)}${lang === 'es' ? '&lang=es' : ''}`, label: t(lang, 'req.invp.err_t') }] : [];
  const join = [{ href: lang === 'es' ? '/es/signup' : '/signup', label: t(lang, 'req.invp.join') }];
  switch (code) {
    case 'sent':
      return htmlPage(t(lang, 'req.invp.sent_t'), t(lang, 'req.invp.sent_p'), { lang, links: join });
    case 'used':
      return htmlPage(t(lang, 'req.invp.used_t'), t(lang, 'req.invp.used_p'), { lang, status: 409, links: join });
    case 'closed':
      return htmlPage(t(lang, 'req.invp.closed_t'), t(lang, 'req.invp.closed_p'), { lang, status: 409, links: join });
    case 'full':
      return htmlPage(t(lang, 'req.invp.full_t'), t(lang, 'req.invp.full_p'), { lang, status: 409, links: join });
    case 'invalid_link':
      return htmlPage(t(lang, 'req.link.inactive_t'), t(lang, 'req.invp.used_p'), { lang, status: 404 });
    case 'bad_name':
      return htmlPage(t(lang, 'req.invp.err_t'), t(lang, 'req.invp.err.name'), { lang, status: 400, links: back });
    case 'bad_email':
      return htmlPage(t(lang, 'req.invp.err_t'), t(lang, 'req.invp.err.email'), { lang, status: 400, links: back });
    case 'bad_message':
      return htmlPage(t(lang, 'req.invp.err_t'), `${t(lang, 'req.invp.err.msg_min', { n: REPLY_MIN })} ${t(lang, 'req.invp.err.msg_max', { n: REPLY_MAX })}`, { lang, status: 400, links: back });
    case 'limited':
      return htmlPage(t(lang, 'req.err.limited'), t(lang, 'req.err.limited'), { lang, status: 429, links: back });
    case 'send_failed':
      return htmlPage(t(lang, 'req.link.error_t'), t(lang, 'req.form.err.unavailable'), { lang, status: 502, links: back });
    default:
      return htmlPage(t(lang, 'req.link.error_t'), t(lang, 'req.form.err.unavailable'), { lang, status: 503, links: back });
  }
}

export async function POST(req: Request) {
  if (!requestInvitesEnabled()) return new Response('Not found', { status: 404 });
  const form = await req.formData().catch(() => null);
  const str = (k: string) => {
    const v = form?.get(k);
    return typeof v === 'string' ? v : '';
  };
  const token = str('token').trim();
  try {
    const r = await replyViaInvite(requestDeps(), { token, name: str('name'), email: str('email'), message: str('message') }, clientIp(req));
    return answer(r.code, r.lang, token);
  } catch {
    return answer('unavailable', 'en', token);
  }
}
