import { t, type Lang } from '@/lib/i18n';

/** Round 47: the status page's answer for an unknown link ('invalid') or a database outage ('error'). */
export function htmlPageText(lang: Lang, kind: 'invalid' | 'error'): { title: string; body: string } {
  return kind === 'invalid'
    ? { title: t(lang, 'req.link.inactive_t'), body: t(lang, 'req.link.inactive_p') }
    : { title: t(lang, 'req.link.error_t'), body: t(lang, 'req.status.error') };
}
