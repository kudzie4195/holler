import { createAdminClient } from '@/lib/supabase/admin';
import { env } from '@/lib/env';
import { htmlPage } from '@/lib/email/html-page';
import { actOnCardEnabled } from '@/lib/act/switch';
import { isActOutcome, saveOutcome, type ActOutcome } from '@/lib/act/outcome';
import { verifyActToken } from '@/lib/act/token';
import { parseLang, t, type DictKey, type Lang } from '@/lib/i18n';

/**
 * Round 44 (HOLLER_ACT_ON_CARD): the one-tap answers in the "How did it go?" follow-up email (lib/act/followup.ts). The signed token names
 * the member, the match and the answer (lib/act/token.ts), so no session is needed. GET never writes (mail scanners open every link): it
 * shows a confirm page whose button POSTs back here. The first answer stands (an answer already given from the card or an earlier link is
 * "Already answered"; the member can still change it on the card). A saved answer moves the card from "I'm on it" to Done, where the card shows
 * it. Off: 404, nothing read. Before migration 0046: "could not save".
 * l=es only picks the words of the page; it is not signed.
 */

const NOT_FOUND = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
const ANSWER_KEY: Record<ActOutcome, DictKey> = { job: 'act.q.job', quote: 'act.q.quote', no_luck: 'act.q.no_luck' };
const only = (lang: Lang) => (lang === 'en' ? {} : { lang });
const feedLink = (lang: Lang) => [{ href: '/app', label: t(lang, 'email.open_feed') }];

function read(req: Request, form?: FormData | null): { token: string; outcome: ActOutcome | null; lang: Lang } {
  const url = new URL(req.url);
  const tok = form?.get('t');
  const a = form?.get('a') ?? url.searchParams.get('a');
  return {
    token: typeof tok === 'string' && tok ? tok : (url.searchParams.get('t') ?? ''),
    outcome: isActOutcome(a) ? a : null,
    lang: parseLang(form?.get('l') ?? url.searchParams.get('l')),
  };
}

function verify(token: string, outcome: ActOutcome | null) {
  if (!outcome || !env.CRON_SECRET) return null;
  return verifyActToken(token, outcome, env.CRON_SECRET);
}

const invalid = (lang: Lang) => htmlPage(t(lang, 'page.verify.invalid_h'), t(lang, 'act.page.invalid_p'), { status: 400, links: feedLink(lang), ...only(lang) });

export function GET(req: Request) {
  if (!actOnCardEnabled()) return NOT_FOUND();
  const { token, outcome, lang } = read(req);
  if (!verify(token, outcome) || !outcome) return invalid(lang);
  const fields: Record<string, string> = { t: token, a: outcome, ...(lang === 'en' ? {} : { l: lang }) };
  return htmlPage(t(lang, 'act.q'), t(lang, 'act.page.p', { answer: t(lang, ANSWER_KEY[outcome]) }), {
    form: { action: '/api/act/outcome', button: t(lang, 'act.page.button'), fields },
    ...only(lang),
  });
}

export async function POST(req: Request) {
  if (!actOnCardEnabled()) return NOT_FOUND();
  const form = await req.formData().catch(() => null);
  const { token, outcome, lang } = read(req, form);
  const ok = verify(token, outcome);
  if (!ok || !outcome) return invalid(lang);
  let r;
  try {
    const db = createAdminClient();
    r = await saveOutcome(db, { userId: ok.userId, matchId: ok.matchId, outcome, via: 'email', now: new Date(), replace: false });
    // Review P2-3: an answered card leaves "I'm on it" and becomes Done, where the card shows the answer and can change it. Only this
    // member's match, and only from saved (a card the member already moved stays where it is). Best effort: the answer is saved.
    if (r === 'recorded') {
      try {
        await db.from('holler_matches').update({ status: 'done' }).eq('id', ok.matchId).eq('user_id', ok.userId).eq('status', 'saved');
      } catch {
        // the answer stands
      }
    }
  } catch {
    r = 'failed' as const;
  }
  if (r === 'recorded') return htmlPage(t(lang, 'act.page.saved_h'), t(lang, 'act.page.saved_p'), { links: feedLink(lang), ...only(lang) });
  if (r === 'already') return htmlPage(t(lang, 'act.page.already_h'), t(lang, 'act.page.already_p'), { links: feedLink(lang), ...only(lang) });
  if (r === 'none' || r === 'invalid') return invalid(lang);
  return htmlPage(t(lang, 'page.error_h'), t(lang, 'act.page.not_ready_p'), { status: r === 'not_ready' ? 503 : 500, links: feedLink(lang), ...only(lang) });
}
