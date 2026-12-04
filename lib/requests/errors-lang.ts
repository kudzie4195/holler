import { DESCRIPTION_MAX, DESCRIPTION_MIN } from './constants';
import { t, type Lang } from '@/lib/i18n';
import type { FieldErrors } from './validate';

/**
 * Round 47 (/es/request): the server's field messages (lib/requests/validate.ts and createRequest, written in English) in the resident's
 * language. English is returned untouched, so the English answers are what they were. A message this table does not know stays as it is.
 */
export function fieldErrorsIn(lang: Lang, errors: FieldErrors): FieldErrors {
  if (lang === 'en') return errors;
  const map: Record<string, string> = {
    'Pick what you need.': t(lang, 'req.form.err.trade'),
    'Pick what you need from the list.': t(lang, 'req.err.trade_list'),
    'Enter a 5-digit ZIP code.': t(lang, 'req.form.err.zip'),
    'We could not find that ZIP code. Check it and try again.': t(lang, 'req.err.zip_unknown'),
    [`Tell businesses a bit more. Use at least ${DESCRIPTION_MIN} characters.`]: t(lang, 'req.form.err.desc_min', { n: DESCRIPTION_MIN }),
    [`Keep it under ${DESCRIPTION_MAX} characters.`]: t(lang, 'req.form.err.desc_max', { n: DESCRIPTION_MAX }),
    'Remove the special characters and try again.': t(lang, 'req.err.special'),
    'Check your email address.': t(lang, 'req.form.err.email'),
    'Tick the box to say you agree.': t(lang, 'req.form.err.consent'),
  };
  const out: FieldErrors = {};
  for (const [k, v] of Object.entries(errors) as [keyof FieldErrors, string][]) out[k] = map[v] ?? v;
  return out;
}
