/**
 * Round 37: the bid inbox. One dedicated e-mail address is signed up for bid alerts from about 75 local governments; every alert that
 * arrives becomes a draft bid the owner publishes with one click (never automatically). Pure and dependency-free.
 *
 * HOLLER_BID_INBOX_ENABLED is OFF unless it is "1", "true", "on" or "yes" (any case). Off means POST /api/inbound/bids answers 404 before
 * it reads the request, the owner page under /app/owner/bids/inbox answers 404, and nothing is stored. Read at call time, server only.
 */
export const BID_INBOX_FLAG = 'HOLLER_BID_INBOX_ENABLED';
/** The shared secret that signs every inbound webhook (Resend's whsec_... signing secret, or the secret a forwarder signs with). Never logged. */
export const BID_INBOX_SECRET_ENV = 'HOLLER_BID_INBOX_WEBHOOK_SECRET';
/** The address the alerts are sent to. Used to refuse mail addressed to any other address on the receiving domain. */
export const BID_INBOX_ADDRESS_ENV = 'HOLLER_BID_INBOX_ADDRESS';
/** Optional YYYY-MM-DD: the day the sign-ups were made. Starts the 21 day clock for a source that has never sent anything. */
export const BID_INBOX_SIGNUP_DATE_ENV = 'HOLLER_BID_INBOX_SIGNUP_DATE';
/** The planned address: a subdomain, so the main domain's mail (MX) is untouched. */
export const DEFAULT_BID_INBOX_ADDRESS = 'bids@in.localholler.com';

const ON = new Set(['1', 'true', 'on', 'yes']);

export function bidInboxEnabled(value: string | undefined = process.env[BID_INBOX_FLAG]): boolean {
  return ON.has((value ?? '').trim().toLowerCase());
}

/** The configured address, lower-cased, or null when unset (then no recipient check is made). */
export function bidInboxAddress(value: string | undefined = process.env[BID_INBOX_ADDRESS_ENV]): string | null {
  const v = (value ?? '').trim().toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v) ? v : null;
}

/** The sign-up day as a Date (UTC midnight), or null when unset or not a real YYYY-MM-DD. */
export function bidInboxSignupDate(value: string | undefined = process.env[BID_INBOX_SIGNUP_DATE_ENV]): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? d : null;
}

/** Largest request body read from the webhook (bytes). A provider sends metadata only; a forwarder may send the text and html. */
export const MAX_BODY_BYTES = 1_000_000;
/** Longest raw text stored per e-mail (characters), after links and contact details are cleaned. */
export const MAX_RAW_TEXT = 20_000;
/** Most bids read from one e-mail. */
export const MAX_ITEMS_PER_EMAIL = 10;
/** A source with no e-mail for this many days is reported in the owner health e-mail. */
export const QUIET_DAYS = 21;
/** No e-mail from ANY source for this many days: the pipe itself is probably broken (DNS, webhook, switch). */
export const SILENT_DAYS = 7;
