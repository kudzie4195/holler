'use server';

import { after } from 'next/server';
import { profileCoverage, type ProfileCoverage } from './profile-coverage';
import { checkLogEnabled } from './log-switch';
import { MAX_ROWS_PER_CALL, takeCallerRows, writeCheckLog } from './log';
import { signupLogInputs } from './log-signup';
import type { Lang } from '@/lib/i18n';
import { hardeningMode } from '@/lib/hardening/switch';

/** Round 50: false only when the switch is on and this caller is over LIMITS.checkIpHour. Log mode records instead. Fails open. */
async function profileCoverageAllowed(): Promise<boolean> {
  try {
    const [{ headers }, { clientIp, hit, LIMITS }, { ipBucket }, { verifiedCrawler }, { isSignedInMember }, { recordWouldLimit }] = await Promise.all([
      import('next/headers'),
      import('@/lib/auth/ratelimit'),
      import('@/lib/hardening/ip'),
      import('@/lib/hardening/crawlers'),
      import('@/lib/hardening/member'),
      import('@/lib/hardening/log-mode'),
    ]);
    const h = await headers();
    const ip = clientIp(new Request('https://holler.invalid/', { headers: h }));
    if (verifiedCrawler(ip, h.get('user-agent')) || (await isSignedInMember(h))) return true;
    const bucket = ipBucket(ip);
    if ((await hit([LIMITS.checkIpHour(bucket)])) !== 'limited') return true;
    if (hardeningMode() === 'log') {
      await recordWouldLimit(hit, 'check', bucket);
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Round 24 FIX2 (review D2): the onboarding and Settings forms ask this as the member types a ZIP or picks a trade. Pure: no database, no
 * write, no cookie; the same public answer /check gives for the same ZIP and trade. Inputs are checked in profileCoverage.
 * Round 38: with HOLLER_CHECK_LOG_ENABLED on, the answer is also logged after the response (lib/check/log.ts, surface 'signup'), unless a
 * privacy signal or an automated agent is on the request. The answer itself is the same either way.
 */
export async function profileCoverageAction(zip: string, trades: string[], lang: string): Promise<ProfileCoverage | null> {
  const l: Lang = lang === 'es' ? 'es' : 'en';
  if (typeof zip !== 'string' || !Array.isArray(trades)) return null;
  // Round 50 (HOLLER_HARDENING_ENABLED, review P2-10): the same hourly per-/64 budget as the free check for anyone who is not a signed-in
  // member or a verified crawler; over it the answer is null (the form shows no line). Off, nothing runs here.
  if (hardeningMode() !== 'off' && !(await profileCoverageAllowed())) return null;
  const answer = profileCoverage(zip.slice(0, 5), trades.slice(0, 12), l);
  if (answer && checkLogEnabled()) {
    try {
      // Loaded only here, so the answer with the switch off imports and runs exactly what it did before.
      const { eventContext } = await import('@/lib/analytics/request');
      const ctx = await eventContext();
      if (!ctx.optedOut && !ctx.automated) {
        const inputs = signupLogInputs(zip.slice(0, 5), trades.slice(0, MAX_ROWS_PER_CALL).map(String), l).slice(0, MAX_ROWS_PER_CALL);
        // Per caller, in memory only (lib/check/log.ts takeCallerRows): a script calling this action cannot skew the owner's demand view.
        const { callerKey } = await import('./log-request');
        if (inputs.length > 0 && takeCallerRows(await callerKey(), inputs.length)) after(async () => void (await Promise.all(inputs.map((i) => writeCheckLog(i)))));
      }
    } catch {
      // the log never changes the answer
    }
  }
  return answer;
}
