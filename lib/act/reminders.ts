/**
 * Round 44 (HOLLER_ACT_ON_CARD): the bid reminder line in the alert email ("Due Wed: Fire Station #18 Roof Replacement"). For a bid the
 * member marked "I'm on it" (status saved, no answer yet) whose due day is 0 to 3 days away on the member's clock, the next alert email
 * carries one line, once per bid (holler_act_outcomes.reminded_at, stamped only after the email went out). Only the redesigned alert email
 * (HOLLER_ALERT_CARDS_V2) carries it; with v2 off the notify route never calls this. Any failure, including no migration 0046: no lines.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { localDay } from '@/lib/email/member-time';
import { dropHiddenBids } from '@/lib/signals/bid-sources';
import { ACT_TABLE } from './outcome';
import { actKindOf, bidDueDay } from './next-step';

type Db = Pick<SupabaseClient, 'from'>;

export const REMIND_DAYS_BEFORE = 3;
const DAY = 86_400_000;

export interface BidReminder {
  matchId: number;
  signalId: number;
  title: string;
  source: string | null;
  dueDay: string;
}

interface Row {
  id: number;
  signal_id: number;
  status: string;
  signal: { id: number; source: string; kind: string; subtype?: string | null; title: string; summary?: string | null; expires_at?: string | null; dueDate?: string | null; url?: string | null } | null;
}

/** Days from the member's today to the due day (both calendar days in `tz`). */
export function daysUntil(dueDay: string, now: Date, tz: string): number {
  const today = localDay(now.getTime(), tz);
  return Math.round((Date.parse(`${dueDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
}

export async function readBidReminders(db: Db, userId: string, now: Date, tz: string): Promise<BidReminder[]> {
  try {
    const { data, error } = await db
      .from('holler_matches')
      .select('id, signal_id, status, signal:holler_signals(id, source, kind, subtype:data->>subtype, title, summary, expires_at, url, dueDate:data->>dueDate)')
      .eq('user_id', userId)
      .eq('status', 'saved')
      .order('id', { ascending: true })
      .limit(200);
    if (error || !Array.isArray(data)) return [];
    const rows = dropHiddenBids(
      (data as unknown as Row[]).map((m) => ({ ...m, signal: Array.isArray(m.signal) ? m.signal[0] : m.signal })),
      undefined,
      now.getTime(),
    );
    const out: BidReminder[] = [];
    for (const m of rows) {
      const s = m.signal;
      if (!s || m.status !== 'saved' || actKindOf({ ...s, contacts: null }) !== 'bid') continue;
      const due = bidDueDay({ dueDate: s.dueDate, expiresAt: s.expires_at });
      if (!due) continue;
      const n = daysUntil(due, now, tz);
      if (n < 0 || n > REMIND_DAYS_BEFORE) continue;
      out.push({ matchId: m.id, signalId: m.signal_id, title: s.title, source: s.source, dueDay: due });
    }
    if (out.length === 0) return [];
    // Once per bid, and never after an answer: the rows in holler_act_outcomes. A failed read (no 0046) means no reminder at all.
    const r = await db.from(ACT_TABLE).select('match_id, reminded_at, outcome').eq('user_id', userId).in('match_id', out.map((b) => b.matchId));
    if (r.error || !Array.isArray(r.data)) return [];
    const done = new Set((r.data as Array<{ match_id?: unknown; reminded_at?: unknown; outcome?: unknown }>).filter((x) => x.reminded_at || x.outcome).map((x) => x.match_id));
    return out.filter((b) => !done.has(b.matchId)).slice(0, 3);
  } catch {
    return [];
  }
}

/**
 * Marks the reminders as sent (after the email went out), with the bid's due day: a bid saved before the switch has no row until now, and
 * the due day is what the follow-up's bids read looks for, so it is asked the day after the due date like any other (review 2 item 1).
 * Best effort.
 */
export async function stampBidReminders(db: Db, userId: string, list: readonly BidReminder[], now: Date): Promise<void> {
  if (list.length === 0) return;
  try {
    await db.from(ACT_TABLE).upsert(
      list.map((b) => ({ user_id: userId, match_id: b.matchId, signal_id: b.signalId, due_on: b.dueDay, reminded_at: now.toISOString() })),
      { onConflict: 'user_id,match_id' },
    );
  } catch {
    // a second reminder is the worst case
  }
}

/** "Due Wed: <title>": the one line the alert email prints (lib/email/alert-v2.ts renders it). */
export { reminderLineFor as reminderLine } from '@/lib/email/alert-v2';
