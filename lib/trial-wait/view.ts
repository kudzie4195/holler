import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { tradeInSentence, tradeLabel } from '@/lib/check/trades';
import { lowerFirst, type Lang } from '@/lib/i18n';
import { track } from '@/lib/analytics/server';
import { createAdminClient } from '@/lib/supabase/admin';
import type { PreviewProfile } from '@/lib/preview/recent';
import { countSentence, loadWaitCounts } from './counts';
import { decideWaiting, type WaitProfile } from './decide';
import { readWaitingRow } from './read';
import { activateWaiting } from './state';
import { trialWaitsEnabled } from './switch';

/**
 * Round 38: what the app shows a member whose trial is waiting (the card in components/trial-waiting-card.tsx). null while
 * HOLLER_TRIAL_WAITS_ENABLED is off, for a member who is not waiting, and on any read failure (the page then shows what it showed before).
 * 'started': the area is live for this member's trade and ZIP now and this call started the trial, so the caller reloads the page to show the
 * real trial (the hourly job would have done the same within the hour).
 * The sentence of counts is the real last-30-days count from holler_signals (lib/trial-wait/counts.ts), or null when it could not be read.
 */
export interface WaitingView {
  kind: 'waiting';
  place: string;
  /** The trade the card names, in the member's language, ready for a sentence. */
  trade: string;
  counts: string | null;
}

export type WaitingViewResult = WaitingView | { kind: 'started' } | null;

type ProfileForView = WaitProfile & PreviewProfile & { user_id: string; city?: string | null; state?: string | null };

export async function loadWaitingView(profile: ProfileForView, lang: Lang, opts: { db?: SupabaseClient; now?: Date } = {}): Promise<WaitingViewResult> {
  if (!trialWaitsEnabled()) return null;
  try {
    const admin = opts.db ?? createAdminClient();
    const row = await readWaitingRow(admin, profile.user_id);
    if (!row || row === 'error' || row.started_at !== null) return null;
    const now = opts.now ?? new Date();
    const d = decideWaiting(profile);
    if (d.live) {
      const r = await activateWaiting(admin, profile.user_id, now, { track: (id) => track('trial_start', { userId: id }) });
      if (r === 'started' || r === 'already') return { kind: 'started' };
      return null;
    }
    const trade = d.trade ?? row.trade;
    const place = profile.city && profile.state ? `${profile.city}, ${profile.state}` : (profile.zip ?? row.zip);
    const counts = await loadWaitCounts(profile, { db: admin, now });
    return {
      kind: 'waiting',
      place,
      trade: lang === 'en' ? tradeInSentence(tradeLabel(trade, 'en')) : lowerFirst(tradeLabel(trade, lang)),
      counts: counts ? countSentence(counts, lang, place) || null : null,
    };
  } catch {
    return null;
  }
}
