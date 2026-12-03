/**
 * Round 44 (HOLLER_ACT_ON_CARD): the follow-up for "I'm on it" cards, run by the daily moat cron (app/api/cron/moat) only while the switch
 * is on (and then in place of the old Useful follow-up: one question, review P1-1). It asks the same one question as the Done card ("How did
 * it go?") by email, once per match, and only for a match that is still "I'm on it" (status saved) with no answer. The candidates come from
 * holler_act_outcomes, newest first, by two bounded reads (review P1-3):
 *  - permit, code violation, 311 and storm cards (and any other card with a next step): 7 days after the member tapped "I'm on it"
 *    (on_it_at). A card saved before the switch has no row and is not asked;
 *  - bids: the day after the bid's due day (due_on, copied from the record when the member tapped "I'm on it").
 * A card more than 30 days past its time is not asked: a backlog never becomes a flood, and never hides a card that is due now.
 *
 * The ask is claimed first (asked_at is written for exactly the chosen matches, only where it is still empty), then the email goes out; a
 * send that fails clears the claim so the next run can try again. At most 5 cards per email and one email per member per 7 days. Only
 * members who can be emailed (decideNotify: alerts on, verified, entitled). The links are signed (lib/act/token.ts) and open a confirm page
 * (app/api/act/outcome): GET shows, POST writes. dry: reads and counts, writes and sends nothing.
 * Before migration 0046 the first read fails and the step reports 'not_ready'.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { chunk, decideNotify, signUnsubscribeToken, type NotifyProfile } from '@/lib/email';
import { escapeHtml, kindLabel, contactAddress, timeAgo, noDash } from '@/lib/email/templates';
import { postalFooterHtml, postalFooterText } from '@/lib/legal/email-footer';
import { EMAIL_STYLE, PRIMARY_BUTTON_STYLE, SECONDARY_BUTTON_STYLE, cardClose, wrapOpen, WRAP_CLOSE } from '@/lib/email/theme';
import { formatDueDate } from '@/lib/signals/bid-card';
import { localizeTitle } from '@/lib/signals/title-i18n';
import { missingStoreColumn, STORE_PROFILE_COLUMNS } from '@/lib/storebilling/source';
import { parseLang, t, type Lang } from '@/lib/i18n';
import { HOLLER_REQUEST_SOURCE } from '@/lib/signals/request-visibility';
import { ACT_TABLE, ACT_OUTCOMES, actTableMissing, type ActOutcome } from './outcome';
import { actKindOf, bidDueDay } from './next-step';
import { actLink } from './token';

type Db = Pick<SupabaseClient, 'from' | 'auth'>;
type SendFn = (input: { to: string; subject: string; html: string; text: string; headers?: Record<string, string> }) => Promise<
  { skipped: true; reason: string } | { skipped?: false; ok: true; id?: string } | { skipped?: false; ok: false; error: string }
>;

const DAY = 86_400_000;
export const ACT_ASK_AFTER_DAYS = 7;
export const ACT_ASK_WINDOW_DAYS = 37;
export const ACT_EMAIL_MAX = 5;
export const ACT_EMAIL_GAP_DAYS = 7;
/** Candidate rows read per run, per read (two reads), newest first: a backlog of old rows can never hide a card that is due now. */
const MAX_ROWS = 5000;
const PAGE = 1000;
const MAX_USERS = 100;

export interface ActFollowUpCounts {
  dry: boolean;
  candidates: number;
  users: number;
  emailed: number;
  emailed_cards: number;
  skipped_gap: number;
  skipped_ineligible: number;
  send_failed: number;
  failed: number;
  error?: string;
}

interface ActRow {
  user_id: string;
  match_id: number;
  signal_id: number;
  on_it_at: string | null;
  due_on: string | null;
}
interface MatchSig {
  id: number;
  source: string;
  kind: string;
  subtype?: string | null;
  title: string;
  summary?: string | null;
  city?: string | null;
  state?: string | null;
  occurred_at: string;
  expires_at?: string | null;
  dueDate?: string | null;
}
interface MatchRow {
  id: number;
  user_id: string;
  status: string;
  signal_id: number;
  signal: MatchSig | MatchSig[] | null;
}

/**
 * When the follow-up for one card is due, or null when it never is (no next step, no time to count from). Pure: the tests drive it.
 * Bids: 00:00 UTC the day after the due day (the row's due_on, else the record's). Others: on_it_at + 7 days.
 */
export function actAskDueAt(s: Pick<MatchSig, 'source' | 'kind' | 'subtype' | 'title' | 'summary' | 'dueDate' | 'expires_at'>, onItAt: string | null, dueOn?: string | null): number | null {
  const kind = actKindOf({ ...s, contacts: null });
  if (!kind) return null;
  if (kind === 'bid') {
    const day = typeof dueOn === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dueOn) ? dueOn.slice(0, 10) : bidDueDay({ dueDate: s.dueDate, expiresAt: s.expires_at });
    if (day) {
      const due = Date.parse(`${day}T00:00:00Z`);
      return Number.isFinite(due) ? due + DAY : null;
    }
  }
  const on = onItAt ? Date.parse(onItAt) : NaN;
  return Number.isFinite(on) ? on + ACT_ASK_AFTER_DAYS * DAY : null;
}

/** True when the card should be asked about at `now`: due, and not past the window. */
export function actAskNow(dueAt: number | null, now: Date): boolean {
  return dueAt !== null && now.getTime() >= dueAt && now.getTime() - dueAt <= (ACT_ASK_WINDOW_DAYS - ACT_ASK_AFTER_DAYS) * DAY;
}

export interface ActFollowUpItem {
  title: string;
  kind: string;
  source?: string | null;
  place: string | null;
  occurredAt: string;
  /** Bids: the due day, for "Bid was due Dec 3". */
  dueDay?: string | null;
  links: Record<ActOutcome, string>;
}

export interface Rendered {
  subject: string;
  html: string;
  text: string;
}

const S = EMAIL_STYLE;

function button(href: string, label: string, primary: boolean): string {
  return `<a href="${escapeHtml(href)}" style="${primary ? `${PRIMARY_BUTTON_STYLE};margin-right:8px` : `${SECONDARY_BUTTON_STYLE};margin-right:8px`};display:inline-block;margin-bottom:8px">${escapeHtml(label)}</a>`;
}

/** The follow-up email. Same frame as the existing outcome email (lib/moat/email.ts); one question, three answers per card. */
export function renderActFollowUp(o: { businessName: string; items: ActFollowUpItem[]; unsubscribeUrl: string; now: Date; lang?: Lang }): Rendered {
  const lang: Lang = o.lang ?? 'en';
  const items = o.items.slice(0, ACT_EMAIL_MAX);
  const contact = contactAddress();
  const subject = t(lang, 'act.fu.subject');
  const eyebrow = t(lang, 'email.eyebrow', { name: noDash(o.businessName) });
  const meta = (it: ActFollowUpItem) => {
    const due = it.dueDay ? formatDueDate(it.dueDay, lang) : null;
    return [kindLabel(it.kind, lang), it.place ? noDash(it.place) : null, due ? t(lang, 'act.fu.bid_due', { date: due }) : timeAgo(it.occurredAt, o.now, lang)].filter(Boolean).join(' | ');
  };
  const title = (it: ActFollowUpItem) => noDash(localizeTitle(it.title, lang, it.source ?? undefined));
  const label = (a: ActOutcome) => t(lang, a === 'job' ? 'act.q.job' : a === 'quote' ? 'act.q.quote' : 'act.q.no_luck');
  const html =
    wrapOpen(560, lang) +
    `<p style="margin:0 0 6px 0;${S.eyebrow}">${escapeHtml(eyebrow)}</p>` +
    `<h1 style="${S.h1};font-size:24px;margin:0 0 16px 0">${escapeHtml(subject)}</h1>` +
    `<p>${escapeHtml(t(lang, 'act.fu.intro'))}</p>` +
    `<ul style="margin:16px 0;padding:0">${items
      .map(
        (it) =>
          `<li style="margin:0 0 20px 0;padding:0;list-style:none"><div style="${S.small}">${escapeHtml(meta(it))}</div><div style="font-size:16px;font-weight:600;margin:2px 0 10px 0">${escapeHtml(title(it))}</div>${ACT_OUTCOMES.map((a, i) => button(it.links[a], label(a), i === 0)).join('')}</li>`,
      )
      .join('')}</ul>` +
    `<p>${escapeHtml(t(lang, 'act.fu.outro'))}</p>` +
    `<p style="${S.small};margin-top:32px">${escapeHtml(t(lang, 'email.footer.why'))} <a href="${escapeHtml(o.unsubscribeUrl)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'email.footer.off'))}</a>.${
      contact ? ` ${escapeHtml(t(lang, 'email.questions'))} <a href="mailto:${escapeHtml(contact)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'email.contact_us'))}</a>.` : ''
    }</p>` +
    cardClose() +
    postalFooterHtml(lang) +
    WRAP_CLOSE;
  const text =
    `${eyebrow}\n\n${subject}\n\n${t(lang, 'act.fu.intro')}\n\n` +
    items.map((it) => `${meta(it)}\n${title(it)}\n${ACT_OUTCOMES.map((a) => `${label(a)}: ${it.links[a]}`).join('\n')}`).join('\n\n') +
    `\n\n${t(lang, 'act.fu.outro')}\n\n${t(lang, 'email.footer.why')}\n${t(lang, 'email.footer.off')}: ${o.unsubscribeUrl}\n${contact ? `${t(lang, 'email.questions')} ${t(lang, 'email.contact_us')}: ${contact}\n` : ''}\n${postalFooterText(lang)}\n`;
  return { subject, html, text };
}

const PROFILE_COLUMNS = 'user_id, business_name, alert_email, subscription_status, trial_ends_at, last_notified_at, email_verified_at, created_at';

export async function runActFollowUps(args: { db: Db; now: Date; dry: boolean; siteUrl: string; secret: string; send: SendFn }): Promise<ActFollowUpCounts> {
  const { db, now, dry, siteUrl, secret, send } = args;
  const counts: ActFollowUpCounts = { dry, candidates: 0, users: 0, emailed: 0, emailed_cards: 0, skipped_gap: 0, skipped_ineligible: 0, send_failed: 0, failed: 0 };
  try {
    // 1. The candidates, from holler_act_outcomes only (review P1-3): rows never answered and never asked whose time falls in the window,
    //    newest first. Bids by their due day (asked the day after it); every other card by its "I'm on it" time (asked 7 days after it).
    //    Rows outside the window, answered or asked are never read, so a backlog of old saved cards cannot starve a card due now.
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const rows: ActRow[] = [];
    const readRows = async (q: () => ReturnType<Db['from']>) => {
      for (let from = 0; from < MAX_ROWS; from += PAGE) {
        const r = await (q() as unknown as { range(a: number, b: number): PromiseLike<{ data: unknown; error: { message: string } | null }> }).range(from, from + PAGE - 1);
        if (r.error) return r.error;
        const got = (r.data ?? []) as ActRow[];
        rows.push(...got);
        if (got.length === 0) break;
      }
      return null;
    };
    const cols = 'user_id, match_id, signal_id, on_it_at, due_on';
    const window = (ACT_ASK_WINDOW_DAYS - ACT_ASK_AFTER_DAYS) * DAY;
    const e1 = await readRows(() =>
      db.from(ACT_TABLE).select(cols).is('outcome', null).is('asked_at', null).is('due_on', null).gte('on_it_at', new Date(now.getTime() - ACT_ASK_WINDOW_DAYS * DAY).toISOString()).lte('on_it_at', new Date(now.getTime() - ACT_ASK_AFTER_DAYS * DAY).toISOString()).order('on_it_at', { ascending: false }) as never,
    );
    const e2 = e1 ? null : await readRows(() =>
      db.from(ACT_TABLE).select(cols).is('outcome', null).is('asked_at', null).gte('due_on', day(now.getTime() - DAY - window)).lte('due_on', day(now.getTime() - DAY)).order('due_on', { ascending: false }) as never,
    );
    const readErr = e1 ?? e2;
    if (readErr) {
      if (actTableMissing(readErr)) return { ...counts, error: 'not_ready' };
      throw new Error(`act read failed: ${readErr.message}`);
    }
    if (rows.length === 0) return counts;
    const acts = new Map<number, ActRow>(rows.map((a) => [a.match_id, a]));
    // 2. Their matches (still "I'm on it"), with the record's public fields. A resident request is never asked about.
    const matches: MatchRow[] = [];
    for (const ids of chunk([...acts.keys()])) {
      const r = await db
        .from('holler_matches')
        .select('id, user_id, status, signal_id, signal:holler_signals(id, source, kind, subtype:data->>subtype, title, summary, city, state, occurred_at, expires_at, dueDate:data->>dueDate)')
        .in('id', ids)
        .eq('status', 'saved');
      if (r.error) throw new Error(`matches read failed: ${r.error.message}`);
      matches.push(...((r.data ?? []) as unknown as MatchRow[]));
    }
    const cands: Array<{ m: MatchRow; s: MatchSig; dueAt: number }> = [];
    for (const m of matches) {
      const s = Array.isArray(m.signal) ? m.signal[0] : m.signal;
      const a = acts.get(m.id);
      if (!s || !a || m.status !== 'saved' || a.user_id !== m.user_id || s.source === HOLLER_REQUEST_SOURCE) continue;
      const dueAt = actAskDueAt(s, a.on_it_at, a.due_on);
      if (actAskNow(dueAt, now)) cands.push({ m, s, dueAt: dueAt as number });
    }
    counts.candidates = cands.length;
    const byUser = new Map<string, typeof cands>();
    // Newest first inside each member's list: at most ACT_EMAIL_MAX a week, the freshest cards first.
    for (const c of cands.sort((x, y) => y.dueAt - x.dueAt)) byUser.set(c.m.user_id, [...(byUser.get(c.m.user_id) ?? []), c]);
    // Every member with a due card is checked (review 2): members who cannot be emailed or were asked this week are skipped first, and the
    // cap of MAX_USERS applies to the emails sent, so they can never take the places of members who can be asked.
    const userIds = [...byUser.keys()];
    counts.users = userIds.length;
    if (userIds.length === 0) return counts;

    // 3. Profiles, languages and the last ask email per member.
    const profiles = new Map<string, NotifyProfile & { user_id: string; business_name: string }>();
    const langs = new Map<string, Lang>();
    const lastAsk = new Map<string, number>();
    for (const ids of chunk(userIds, 100)) {
      const read = (cols: string) => db.from('holler_profiles').select(cols).in('user_id', ids);
      let p = await read(`${PROFILE_COLUMNS}, ${STORE_PROFILE_COLUMNS}`);
      if (p.error && missingStoreColumn(p.error.message)) p = await read(PROFILE_COLUMNS);
      if (p.error) throw new Error(`profiles read failed: ${p.error.message}`);
      for (const row of (p.data ?? []) as unknown as Array<NotifyProfile & { user_id: string; business_name: string }>) profiles.set(row.user_id, row);
      try {
        const l = await db.from('holler_profiles').select('user_id, language').in('user_id', ids);
        if (!l.error) for (const row of (l.data ?? []) as unknown as Array<{ user_id?: unknown; language?: unknown }>) if (typeof row.user_id === 'string') langs.set(row.user_id, parseLang(row.language));
      } catch {
        // English
      }
      const g = await db.from(ACT_TABLE).select('user_id, asked_at').in('user_id', ids).gte('asked_at', new Date(now.getTime() - ACT_EMAIL_GAP_DAYS * DAY).toISOString());
      if (g.error) throw new Error(`gap read failed: ${g.error.message}`);
      for (const row of (g.data ?? []) as unknown as Array<{ user_id: string; asked_at: string }>) lastAsk.set(row.user_id, Math.max(lastAsk.get(row.user_id) ?? 0, Date.parse(row.asked_at) || 0));
    }

    for (const userId of userIds) {
      if (counts.emailed >= MAX_USERS) break;
      try {
        const prof = profiles.get(userId);
        if (!prof || !decideNotify(prof, now, 0).ok) {
          counts.skipped_ineligible++;
          continue;
        }
        if (now.getTime() - (lastAsk.get(userId) ?? 0) < ACT_EMAIL_GAP_DAYS * DAY) {
          counts.skipped_gap++;
          continue;
        }
        const chosen = (byUser.get(userId) ?? []).slice(0, ACT_EMAIL_MAX);
        if (dry) {
          counts.emailed++;
          counts.emailed_cards += chosen.length;
          continue;
        }
        // Claim: asked_at only where it is still empty and no answer came in since the read (another run, or the member on the card).
        // Only the matches this run claimed are emailed.
        const stamp = now.toISOString();
        const claim = await db.from(ACT_TABLE).update({ asked_at: stamp }).eq('user_id', userId).in('match_id', chosen.map((c) => c.m.id)).is('asked_at', null).is('outcome', null).select('match_id');
        if (claim.error) throw new Error(claim.error.message);
        const claimed = new Set(((claim.data ?? []) as Array<{ match_id: number }>).map((r) => r.match_id));
        const mine = chosen.filter((c) => claimed.has(c.m.id));
        if (mine.length === 0) continue;
        const release = async () => {
          await db.from(ACT_TABLE).update({ asked_at: null }).eq('user_id', userId).in('match_id', mine.map((c) => c.m.id)).eq('asked_at', stamp);
        };
        const { data: u, error: uErr } = await db.auth.admin.getUserById(userId);
        const email = u?.user?.email;
        if (uErr || !email) {
          await release();
          counts.failed++;
          continue;
        }
        const lang: Lang = langs.get(userId) ?? 'en';
        const items: ActFollowUpItem[] = mine.map(({ m, s }) => ({
          title: s.title,
          kind: s.kind,
          source: s.source,
          place: [s.city, s.state].filter(Boolean).join(', ') || null,
          occurredAt: s.occurred_at,
          dueDay: actKindOf({ ...s, contacts: null }) === 'bid' ? (acts.get(m.id)?.due_on?.slice(0, 10) ?? bidDueDay({ dueDate: s.dueDate, expiresAt: s.expires_at })) : null,
          links: Object.fromEntries(ACT_OUTCOMES.map((a) => [a, actLink(siteUrl, a, userId, m.id, secret, now, lang)])) as Record<ActOutcome, string>,
        }));
        const unsubscribeUrl = `${siteUrl}/api/cron/notify/unsubscribe?t=${encodeURIComponent(signUnsubscribeToken(userId, secret))}`;
        const mail = renderActFollowUp({ businessName: prof.business_name || t(lang, 'alerts.you'), items, unsubscribeUrl, now, lang });
        const res = await send({ to: email, subject: mail.subject, html: mail.html, text: mail.text, headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
        if ('skipped' in res && res.skipped) {
          await release();
          continue;
        }
        if (!('ok' in res) || !res.ok) {
          await release();
          counts.send_failed++;
          continue;
        }
        counts.emailed++;
        counts.emailed_cards += mine.length;
      } catch (e) {
        console.error('[moat] act follow-up failed for a member', e instanceof Error ? e.message : e);
        counts.failed++;
      }
    }
    return counts;
  } catch (e) {
    console.error('[moat] act follow-up failed', e instanceof Error ? e.message : e);
    return { ...counts, error: 'failed' };
  }
}
