/**
 * Round 38: English words for the waiting trial (HOLLER_TRIAL_WAITS_ENABLED, lib/trial-wait): the line on a limited /check answer, the card in the
 * app and on the sign-up confirmation, and the two emails. Spread into en.ts; es-trialwait.ts has the same keys.
 * Plain words and nothing the data does not back: a count is a real count of public records the last 30 days; no promise of work, no date the
 * code cannot know ("the day your area goes live" is when a cell becomes live in the cell table, which changes only when the site is deployed).
 */
export const EN_TRIALWAIT = {
  'chk.trial_waits': 'This area is not live yet. If you sign up now, your free trial starts the day it goes live, not today.',

  // Real counts, by kind. {list} is built from these.
  'tw.kind.permits.one': 'building permit',
  'tw.kind.permits.many': 'building permits',
  'tw.kind.bids.one': 'open bid',
  'tw.kind.bids.many': 'open bids',
  'tw.kind.storms.one': 'storm report',
  'tw.kind.storms.many': 'storm reports',
  'tw.kind.other.one': 'other public record',
  'tw.kind.other.many': 'other public records',
  'tw.near.at_least': 'at least ',
  'tw.near.some': 'Near {place}, in the last {days} days, Holler recorded {floor}{list} that match your trades.',
  'tw.near.none': 'Near {place}, Holler has not recorded a public record that matches your trades in the last {days} days.',

  // The card in the app and on the sign-up confirmation.
  'tw.wait.h': 'Your area is not live yet',
  'tw.wait.p1': 'Holler is not live for {trade} near {place} yet. Your free trial has not started, and nothing is charged. It starts the day your area goes live, with the full {days} days.',
  'tw.wait.p2': 'You can change your trade or ZIP code in Settings. If you pick a trade and ZIP that are live today, your trial starts right away. You can also delete your account at any time.',
  'tw.wait.billing': 'Plans and billing open when your free trial starts. Nothing is charged while you wait.',
  'tw.wait.setup_h': 'You are signed up, and your trial is waiting.',
  'tw.wait.setup_sub': 'Here is what Holler sees near you today.',
  'tw.wait.settings': 'Change my trade or ZIP',

  // Email 1: sent once, after the address is confirmed.
  'tw.mail.w.subject': 'Not live near you yet',
  'tw.mail.w.first': 'Thanks for signing up. Holler is not live for {trade} near {place} yet, so your free trial has not started and nothing will be charged.',
  'tw.mail.w.starts': 'Your {days}-day free trial starts the day your area goes live. We will email you that day.',
  'tw.mail.w.change': 'You can change your trade or ZIP code in Settings. If you pick a trade and ZIP that are live today, your trial starts right away.',
  'tw.mail.w.cta': 'Open Settings',
  'tw.mail.footer': 'You get this because you signed up for Holler. It is one email about your trial waiting for your area, separate from alert emails.',

  // Email 2: sent once, the day the trial starts.
  'tw.mail.l.subject': 'Your area is live, your free trial starts today',
  'tw.mail.l.first': 'Holler is now live for {trade} near {place}. Your {days}-day free trial starts today and ends on {end}.',
  'tw.mail.l.what': 'Public records near {place} that match your trades now arrive as alerts at this email address, and each one links to its public source.',
  'tw.mail.l.no_card': 'No card is needed. Nothing is charged unless you pick a plan.',
} as const;
