import 'server-only';
import type { Coverage } from './cells';
import { checkLogEnabled } from './log-switch';
import { checkVerdictOf, newCheckId, writeCheckLog, type CheckLogInput } from './log';
import { eventContext } from '@/lib/analytics/request';
import type { Lang } from '@/lib/i18n';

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
