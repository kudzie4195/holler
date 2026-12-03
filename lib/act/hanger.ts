/**
 * Round 44 (HOLLER_ACT_ON_CARD): the door hanger started from a card (/app/lists/door-hanger?match=<id>). The match must be the member's
 * OWN (read with the member's RLS client AND filtered by user_id); any other id, a malformed one or a failed read gives no prefill and the
 * page is the plain hanger. Only the record's hundred-block is prefilled (blockOf never returns an address: a building permit's exact
 * address is not a block), plus the member's own first trade. The business name already comes from the profile; the profile has no phone.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasKey, t, type Lang } from '@/lib/i18n';
import { actKindOf, blockOf } from './next-step';
import type { HangerAct } from '@/components/lists/door-hanger';

type Db = Pick<SupabaseClient, 'from'>;

/** The match id from ?match=, or null. */
export function matchParam(raw: string | string[] | undefined): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== 'string' || !/^\d{1,15}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The member's first trade in words for a sentence ("roofing"); an all-caps label stays ("HVAC"). */
export function tradeWordsFor(categories: readonly string[] | null | undefined, lang: Lang): string {
  const id = categories?.[0];
  if (!id) return '';
  const key = `trade.${id}`;
  const label = hasKey(key) ? t(lang, key as 'trade.roofing') : id.replace(/-/g, ' ');
  return /^[A-Z0-9]{2,}\b/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

interface Sig {
  source: string;
  kind: string;
  subtype?: string | null;
  title: string;
  summary?: string | null;
  city?: string | null;
  state?: string | null;
}

export async function hangerPrefill(db: Db, userId: string, matchId: number | null, profile: { categories?: string[] | null }, lang: Lang): Promise<HangerAct | null> {
  if (!matchId || !userId) return null;
  try {
    const { data, error } = await db
      .from('holler_matches')
      .select('id, signal:holler_signals(source, kind, subtype:data->>subtype, title, summary, city, state)')
      .eq('id', matchId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error || !data) return null;
    const raw = (data as { signal?: Sig | Sig[] | null }).signal;
    const s = Array.isArray(raw) ? raw[0] : raw;
    if (!s) return null;
    const kind = actKindOf({ ...s, contacts: null });
    const place = [s.city, s.state].filter(Boolean).join(', ') || null;
    const permit = kind === 'permit' || kind === 'permit_named';
    const words = (l: Lang) => {
      const block = permit ? null : blockOf({ ...s, place }, l);
      return { ...(block ? { block } : {}), trade: tradeWordsFor(profile.categories, l) };
    };
    const byLang = { en: words('en'), es: words('es') } as Record<Lang, { block?: string; trade: string }>;
    return { ...byLang[lang], records: kind === 'violation' || kind === '311', byLang };
  } catch {
    return null;
  }
}
