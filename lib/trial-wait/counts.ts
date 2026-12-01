import type { SupabaseClient } from '@supabase/supabase-js';
import { recentPreviewFor, type PreviewProfile, type RecentPreview } from '@/lib/preview/recent';
import { t, type Lang } from '@/lib/i18n';

/**
 * Round 38: "what Holler sees near you", the real counts for a member whose trial is waiting. Same helper the sign-up preview uses
 * (lib/preview/recent.ts recentPreviewFor: the records in holler_signals that would have matched the member's ZIP, radius and trades, through
 * the scanner's own matcher), over the last WAIT_COUNT_DAYS days instead of 90. Never an invented number:
 *   - a kind with 0 is left out of the sentence;
 *   - a read that stopped at its row cap says "at least";
 *   - a read that failed returns null and the caller prints no count at all.
 * Kinds: building permits, open bids, storm reports, and everything else together ("other public records").
 */
export const WAIT_COUNT_DAYS = 30;

export interface WaitCounts {
  days: number;
  permits: number;
  bids: number;
  storms: number;
  other: number;
  total: number;
  /** True when a read hit its row cap: every number is a floor. */
  capped: boolean;
}

/** The four kinds from one preview. `other` is what is left, so the four always add up to the total. */
export function groupCounts(p: RecentPreview, days: number = WAIT_COUNT_DAYS): WaitCounts {
  const by = new Map(p.byType.map((x) => [x.key, x.count] as const));
  const permits = by.get('permit') ?? 0;
  const storms = by.get('storm-report') ?? 0;
  const bids = Math.min(p.bids ?? 0, Math.max(0, p.total - permits - storms));
  const other = Math.max(0, p.total - permits - storms - bids);
  return { days, permits, bids, storms, other, total: p.total, capped: p.capped };
}

/** The counts for a profile, or null when the profile has no usable area or trades, or the records cannot be read. */
export async function loadWaitCounts(profile: PreviewProfile, opts: { db?: SupabaseClient; now?: Date } = {}): Promise<WaitCounts | null> {
  const p = await recentPreviewFor(profile, { ...opts, days: WAIT_COUNT_DAYS, countBids: true });
  return p ? groupCounts(p) : null;
}

const KINDS = ['permits', 'bids', 'storms', 'other'] as const;

const n = (v: number) => v.toLocaleString('en-US');

/** "12 building permits, 3 open bids and 1 storm report"; a kind with 0 is not in it. Empty string when every kind is 0. */
export function countList(c: WaitCounts, lang: Lang): string {
  const parts = KINDS.filter((k) => c[k] > 0).map((k) => `${n(c[k])} ${t(lang, `tw.kind.${k}.${c[k] === 1 ? 'one' : 'many'}` as 'tw.kind.permits.one')}`);
  if (parts.length <= 1) return parts[0] ?? '';
  const and = lang === 'es' ? 'y' : 'and';
  return `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}`;
}

/** The sentence under the waiting card and in the first email. `place` is "City, ST". */
export function countSentence(c: WaitCounts, lang: Lang, place: string): string {
  const list = countList(c, lang);
  // A zero from a read that stopped at its row cap is not a fact: no sentence.
  if (!list && c.capped) return '';
  if (!list) return t(lang, 'tw.near.none', { place, days: c.days });
  return t(lang, 'tw.near.some', { place, days: c.days, floor: c.capped ? t(lang, 'tw.near.at_least') : '', list });
}
