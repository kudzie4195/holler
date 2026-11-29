import { matchScope } from '@/lib/plan';
import { holdOf } from './alert-gate';
import { isAlertLabel, pwDecides, pwMemberLabel, pwRuleOf, recordLabelInput } from './lead-rules';
import { carriedTrades } from './permit-routing';
import { pwPlaceOf, PW_WINDOW_DAYS, type PwPast } from './pw-caps';
import { isPwMember, PW_TRADE } from './pw-switch';
import { PAGE_SIZE, type Db } from './store';
import type { MatchProfile } from './match';

/** Pages read per chunk of members (PAGE_SIZE rows each). */
export const PW_HISTORY_MAX_PAGES = 20;
/** A cut-off read leaves the chunk unknown when the oldest row it did read is newer than this: today's rows may be among those missed. */
const TODAY_SAFETY_MS = 36 * 3_600_000;

/**
 * Round 35 review (P1-1; second review P2-C, P3): what each pressure-washing member already holds from the last 7 days, for the volume caps
 * of matchSignals (lib/signals/pw-caps.ts). Read-only: holler_matches (id, user_id, signal_id, created_at, alert_hold) and holler_signals
 * (id, source, kind, categories, data->>subtype, title, summary, lat, lon). Only members the pw rules apply to are read (none while
 * HOLLER_PW_RULES_ENABLED is off: no query at all).
 *
 * Only cards the member sees UNDER THE PW TRADE count (the pw rule wants the record and no other trade of the member outranks it), so a
 * roof-only permit stored before the switch, or a card shown under another trade, never takes a place. Whether a card went out as an alert
 * is its own hold (none) and its pw label.
 *
 * The matches are read newest first. A chunk of 100 members that fills all PW_HISTORY_MAX_PAGES pages is cut off at its OLDEST rows; when the
 * oldest row it did read is still from the last 36 hours, today's rows may be missing, so every member of that chunk lands in `unknown`.
 * A member whose read fails is returned in `unknown` too: matchSignals then holds every graffiti alert for them, so a failed or cut-off
 * read never sends more than the cap.
 */
export async function loadPwHistory(db: Db, profiles: readonly MatchProfile[], now: Date): Promise<{ history: Map<string, PwPast[]>; unknown: Set<string> }> {
  const pw = profiles.filter((p) => isPwMember(matchScope(p).categories));
  const users = pw.map((p) => p.user_id);
  const tradesOf = new Map(pw.map((p) => [p.user_id, matchScope(p).categories] as const));
  const history = new Map<string, PwPast[]>();
  const unknown = new Set<string>();
  if (users.length === 0) return { history, unknown };
  const since = new Date(now.getTime() - PW_WINDOW_DAYS * 86_400_000).toISOString();
  try {
    type M = { user_id: string; signal_id: number; created_at: string; alert_hold?: string | null };
    const matches: M[] = [];
    for (let i = 0; i < users.length; i += 100) {
      const part = users.slice(i, i + 100);
      const read = async (cols: string): Promise<{ rows: M[]; cut: boolean }> => {
        const rows: M[] = [];
        let offset = 0;
        for (let page = 0; page < PW_HISTORY_MAX_PAGES; page++) {
          const { data, error } = await db
            .from('holler_matches')
            .select(cols)
            .in('user_id', part)
            .gte('created_at', since)
            .order('id', { ascending: false })
            .range(offset, offset + PAGE_SIZE - 1);
          if (error) throw new Error(error.message);
          const got = (data ?? []) as unknown as M[];
          if (got.length === 0) return { rows, cut: false };
          rows.push(...got);
          offset += got.length;
        }
        return { rows, cut: true };
      };
      let res: { rows: M[]; cut: boolean };
      try {
        res = await read('user_id, signal_id, created_at, alert_hold');
      } catch (e) {
        // Before migration 0027 there is no hold column: every stored card counts as sent, which can only lower what goes out.
        if (!/alert_hold/i.test(e instanceof Error ? e.message : String(e))) throw e;
        res = await read('user_id, signal_id, created_at');
      }
      matches.push(...res.rows);
      if (res.cut) {
        const oldest = Math.min(...res.rows.map((m) => Date.parse(m.created_at)).filter(Number.isFinite));
        if (!Number.isFinite(oldest) || oldest > now.getTime() - TODAY_SAFETY_MS) for (const u of part) unknown.add(u);
      }
    }
    const ids = [...new Set(matches.map((m) => m.signal_id))];
    type S = { id: number; source: string; kind: string | null; subtype: string | null; categories: string[] | null; title: string | null; summary: string | null; lat: number | null; lon: number | null };
    const sig = new Map<number, S>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db.from('holler_signals').select('id, source, kind, categories, subtype:data->>subtype, title, summary, lat, lon').in('id', ids.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const r of (data ?? []) as unknown as S[]) sig.set(r.id, r);
    }
    for (const m of matches) {
      const s = sig.get(m.signal_id);
      const memberTrades = tradesOf.get(m.user_id);
      if (!s || !memberTrades) continue;
      const input = recordLabelInput(s);
      if (!pwDecides(input)) continue;
      // Shown under the pw trade: the pw rule wants it and no other trade of the member gives it a better label.
      const shared = carriedTrades(input, s.categories).filter((c) => memberTrades.includes(c));
      const { label, trade } = pwMemberLabel(input, shared);
      if (trade !== PW_TRADE || label === 'context') continue;
      const place = pwPlaceOf(pwRuleOf(input).kind, s);
      if (!place) continue;
      const at = Date.parse(m.created_at);
      if (!Number.isFinite(at)) continue;
      const list = history.get(m.user_id) ?? [];
      list.push({ place, at, alert: !holdOf(m) && isAlertLabel(label) });
      history.set(m.user_id, list);
    }
  } catch {
    for (const u of users) unknown.add(u);
    history.clear();
  }
  return { history, unknown };
}
