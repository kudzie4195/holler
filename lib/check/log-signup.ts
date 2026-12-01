import { coverageFor } from './cells';
import { isServedZip } from './coverage';
import { checkVerdictOf, type CheckLogInput } from './log';
import { lookupZip } from '@/lib/geo';
import type { Lang } from '@/lib/i18n';

const TRADE_RE = /^[a-z0-9-]{1,40}$/;

/**
 * Round 38: the log rows for the sign-up coverage line (lib/check/profile-coverage.ts). That line asks the same coverageFor and isServedZip
 * the ZIP check asks, so its verdict is the /check verdict. One row per picked trade, up to 12 (the line's own limit). Empty for a ZIP that is
 * not a known 5-digit ZIP. Pure.
 */
export function signupLogInputs(zip: string, trades: readonly string[], lang: Lang): CheckLogInput[] {
  const place = /^\d{5}$/.test(zip) ? lookupZip(zip) : null;
  const picked = [...new Set(trades.filter((x) => typeof x === 'string' && TRADE_RE.test(x)))].slice(0, 12);
  if (!place || picked.length === 0) return [];
  const served = isServedZip(place);
  return picked.map((trade) => {
    const c = coverageFor(place, trade, served);
    return { trade, zip, verdict: checkVerdictOf(c, served), cell: c.centre, lang, surface: 'signup' as const, checkId: null };
  });
}
