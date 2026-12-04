import { tradeGroups } from '@/lib/check/trades';
import { PRESSURE_WASHING_ID } from '@/lib/plan/composite-trades';
import { t, type DictKey, type Lang } from '@/lib/i18n';
import { APP_CHOICES, FEEDBACK_ERRORS, MESSAGE_MAX, OTHER_MAX, PLACE_MAX, EMAIL_MAX, type AppChoice, type FeedbackError } from './model';

/**
 * Round 49: the feedback form's words and trade list for one language, resolved on the server and handed to the form as plain strings
 * (the dialog is a client component and carries no dictionary). The trade list is the same grouped list the free check offers.
 */
export interface FeedbackWords {
  lang: Lang;
  button: string;
  title: string;
  intro: string;
  trade: string;
  tradeNone: string;
  tradeOther: string;
  tradeOtherLabel: string;
  tradeGroups: { label: string | null; options: { id: string; label: string }[] }[];
  app: string;
  apps: { id: AppChoice; label: string }[];
  place: string;
  placeHint: string;
  message: string;
  messageHint: string;
  email: string;
  emailHint: string;
  memberNote: string;
  send: string;
  sending: string;
  close: string;
  back: string;
  thanks: string;
  errors: Record<FeedbackError, string>;
  privacy: string;
  max: { message: number; other: number; place: number; email: number };
}

export function feedbackWords(lang: Lang): FeedbackWords {
  const w = (k: DictKey) => t(lang, k);
  return {
    lang,
    button: w('fb.button'),
    title: w('fb.title'),
    intro: w('fb.intro'),
    trade: w('fb.trade'),
    tradeNone: w('fb.trade_none'),
    tradeOther: w('fb.trade_other'),
    tradeOtherLabel: w('fb.trade_other_label'),
    // The composite "Pressure washing" chip of the check is not a trade id: the form offers real trades only.
    tradeGroups: tradeGroups(lang).map((g) => ({ label: g.label, options: g.options.filter((o) => o.id !== PRESSURE_WASHING_ID) })),
    app: w('fb.app'),
    apps: APP_CHOICES.map((id) => ({ id, label: w(`fb.app.${id}` as DictKey) })),
    place: w('fb.place'),
    placeHint: w('fb.place_hint'),
    message: w('fb.message'),
    messageHint: w('fb.message_hint'),
    email: w('fb.email'),
    emailHint: w('fb.email_hint'),
    memberNote: w('fb.member_note'),
    send: w('fb.send'),
    sending: w('fb.sending'),
    close: w('fb.close'),
    back: w('fb.back'),
    thanks: w('fb.thanks'),
    errors: Object.fromEntries(FEEDBACK_ERRORS.map((e) => [e, w(`fb.err.${e}` as DictKey)])) as Record<FeedbackError, string>,
    privacy: w('fb.privacy'),
    max: { message: MESSAGE_MAX, other: OTHER_MAX, place: PLACE_MAX, email: EMAIL_MAX },
  };
}

/** Round 49 (review P2-5): the only words every page carries for the button; the form's words come when the dialog opens. */
export function feedbackLabels(lang: Lang): { button: string; close: string; loading: string; failed: string } {
  return { button: t(lang, 'fb.button'), close: t(lang, 'fb.close'), loading: t(lang, 'fb.loading'), failed: t(lang, 'fb.err.failed') };
}
