import 'server-only';
import type { Coverage } from './cells';
import { checkLogEnabled } from './log-switch';
import { checkVerdictOf, newCheckId, takeCallerRows, writeCheckLog, type CheckLogInput } from './log';
import { headers } from 'next/headers';
import { eventContext } from '@/lib/analytics/request';
import type { Lang } from '@/lib/i18n';

/**
 * An in-memory key for the per-caller limit (network address of the request). Used only as a Map key for a minute, never stored or logged.
 * null when the request has no readable address: nothing is logged for it.
 */
export async function callerKey(): Promise<string | null> {
  try {
    const h = await headers();
    const ip = (h.get('x-forwarded-for') ?? '').split(',')[0].trim() || h.get('x-real-ip') || '';
    return ip.slice(0, 64) || null;
  } catch {
    return null;
  }
}

/**
 * Round 38: what a /check page does for the outcome log. Returns null while HOLLER_CHECK_LOG_ENABLED is off (the page then does nothing at all
 * and its output is what it was), and also for a visitor with a privacy signal (Global Privacy Control or Do Not Track) or an automated user
 * agent, the same rule the funnel step follows. The page calls `run` inside after(), so the write happens after the response is sent.
 * `checkId` is the opaque id the sign-up button carries (lib/check/log.ts); null on a waitlist answer, which has no sign-up button.
 */
export async function prepareCheckLog(args: {
  zip: string;
  trade: string;
  answer: Coverage;
  served: boolean;
  lang: Lang;
}): Promise<{ checkId: string | null; run: () => Promise<void> } | null> {
  try {
    if (!checkLogEnabled()) return null;
    const ctx = await eventContext();
    if (ctx.optedOut || ctx.automated) return null;
    // One caller cannot flood the log: past the per-minute limit nothing is logged and the page is unchanged (no id on the button).
    if (!takeCallerRows(await callerKey(), 1)) return null;
    const checkId = args.answer.state === 'waitlist' ? null : newCheckId();
    const input: CheckLogInput = {
      trade: args.trade,
      zip: args.zip,
      verdict: checkVerdictOf(args.answer, args.served),
      cell: args.answer.centre,
      lang: args.lang,
      surface: 'check',
      checkId,
    };
    return { checkId, run: () => writeCheckLog(input) };
  } catch {
    return null;
  }
}
