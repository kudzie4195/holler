/**
 * Round 40 (HOLLER_WEEKLY_RECAP): the Monday recap email. Sent by the notify cron after the alert emails, only while the switch is on,
 * and only once migration 0045 is applied (holler_profiles.last_recap_at and alert_mode; before it the candidate read fails and the step
 * ends with error 'not_ready', sending nothing).
 *
 * Who gets it: email alerts on, a verified email, an active trial or a paid plan paid now (decideNotify, the digest's own gate), an
 * account at least 7 days old, and it is Monday between 7am and noon on the member's clock (lib/email/member-time.ts), and the step has
 * not run for this member since Monday 00:00 local. A member whose week had no alert-worthy match gets nothing (the quiet-week email,
 * its own switch, covers that); last_recap_at is stamped either way so the week is not read again on every run.
 *
 * What it says, from the member's own matches of the last 7 days (the alert labels only, as the digest emails them; held and dismissed
 * matches and hidden bids left out): counts per kind, and up to three "act on these first" picks, each one only when the data holds it:
 *  1. the largest job value listed on a permit;
 *  2. two or more records on one street (from the permit's address or the record's block);
 *  3. the blocks of code violations and 311 requests, for the door hanger.
 * Then a one-tap feedback question (job / quote / not yet) and a "Switch to recap only" link. Both are signed links (lib/email/token.ts
 * signScopedToken) to app/api/alerts/recap, which shows a confirm page on GET and writes only on POST (mail scanners open every link).
 * No open tracking: no pixel, no per-link redirect.
 */
import { parseLang, t, type Lang } from '@/lib/i18n';
import { STORE_PROFILE_COLUMNS } from '@/lib/storebilling/source';
import { matchScope } from '@/lib/plan/scope';
import { TRIAL_DAYS } from '@/lib/auth/membership';
import { holdOf } from '@/lib/signals/alert-gate';
import { dropHiddenBids } from '@/lib/signals/bid-sources';
import { jobValueOf, formatMoney, VALUE_SELECT } from '@/lib/signals/permit-value';
import { DEADLINE_SELECT, deadlineOf, demoteExpired, isAlertLabel, labelForMember, recordLabelInput } from '@/lib/signals/lead-rules';
import { weekStartMs } from '@/lib/season/active';
import { postalFooterHtml, postalFooterText } from '@/lib/legal/email-footer';
import { chunk, decideNotify, type NotifyProfile } from './notify-logic';
import { contactHtml, contactLine, contactText, digestPlace, escapeHtml, noDash, type DigestItem, type Rendered } from './templates';
import { loadMemberContacts } from '@/lib/outreach/loader';
import { emailContact } from '@/lib/outreach/plan';
import { alertGroupOf, cardHeadline, tidyCaps, trialDayOf, type AlertGroup } from './alert-v2';
import { memberTimeZone, wallClock } from './member-time';
import { signUnsubscribeToken } from './token';
import { RECAP_ACTIONS, recapLink, type RecapAction, type RecapAnswer } from './recap-token';
import { EMAIL_COLORS as C, EMAIL_FONTS as F, EMAIL_STYLE as S, cardTableHtml, digestDarkModeCss, wrapOpen, WRAP_CLOSE } from './theme';
import { readActResults, type ActResults } from '@/lib/act/results';

const DAY_MS = 86_400_000;
export const RECAP_DAYS = 7;
/** Monday, from 7am to before noon on the member's clock. */
export const RECAP_START_HOUR = 7;
export const RECAP_END_HOUR = 12;
const PAGE = 1000;
const MAX_PAGES = 5;
const MAX_MATCHES = 500;

// ---- signed links: lib/email/recap-token.ts --------------------------------------------------------------------------------------

// ---- selection ------------------------------------------------------------------------------------------------------------------------

export interface RecapRow {
  matchId: number;
  /** holler_signals.id, for the contact read. */
  signalId?: number | null;
  item: DigestItem;
  /** Whole dollars on a permit, else null. */
  jobValue: number | null;
}

export interface RecapPick {
  kind: 'value' | 'street' | 'blocks';
  title: string;
  body: string | null;
  href: string;
  linkLabel: string;
  rows: number[];
}

/** "W 10TH ST" from "1601 W 10TH ST"; "SCHICK ROAD" from "8900 block of SCHICK ROAD". Null when no street can be read. */
export function streetOf(place: { text: string; kind: string }): string | null {
  if (place.kind === 'address') {
    const m = /^\s*\d+[A-Z]?(?:-\d+)?\s+(.+?)\s*$/i.exec(place.text.split(',')[0]);
    return m ? m[1].toUpperCase() : null;
  }
  if (place.kind === 'block') {
    const m = /(?:block of|cuadra \S+ de)\s+(.+?)\s*$/i.exec(place.text);
    return m ? m[1].toUpperCase() : null;
  }
  return null;
}

export function recapPicks(rows: readonly RecapRow[], appUrl: string, lang: Lang): RecapPick[] {
  const base = appUrl.replace(/\/$/, '');
  const card = (id: number) => `${base}#card-${id}`;
  const picks: RecapPick[] = [];
  // 1. The largest job value listed on a permit.
  const valued = rows.filter((r) => alertGroupOf(r.item) === 'permit' && typeof r.jobValue === 'number' && r.jobValue > 0).sort((a, b) => (b.jobValue ?? 0) - (a.jobValue ?? 0));
  if (valued[0]) {
    const r = valued[0];
    const contact = r.item.contact?.name ? contactLine(r.item.contact, lang) : null;
    picks.push({
      kind: 'value',
      title: `${noDash(cardHeadline(r.item, lang))} · ${formatMoney(r.jobValue as number)}`,
      body: contact,
      href: card(r.matchId),
      linkLabel: t(lang, 'email.act.open_card'),
      rows: [r.matchId],
    });
  }
  // 2. Two or more on one street (any kind), the street with the most.
  const byStreet = new Map<string, RecapRow[]>();
  for (const r of rows) {
    const st = streetOf(digestPlace(r.item, lang));
    if (!st) continue;
    byStreet.set(st, [...(byStreet.get(st) ?? []), r]);
  }
  const street = [...byStreet.entries()].filter(([, l]) => l.length >= 2).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
  if (street) {
    const [name, list] = street;
    const g = alertGroupOf(list[0].item);
    const sameKind = list.every((r) => alertGroupOf(r.item) === g);
    const what = t(lang, `alerts.group.${sameKind ? g : 'other'}.many` as Parameters<typeof t>[1]);
    picks.push({
      kind: 'street',
      title: t(lang, 'recap.street.line', { street: tidyCaps(name), n: list.length, what }),
      body: t(lang, 'recap.street.body'),
      href: base,
      linkLabel: t(lang, 'email.open_feed'),
      rows: list.map((r) => r.matchId),
    });
  }
  // 3. Door hanger blocks: the distinct blocks of violations and 311 requests.
  const blockRows = rows.filter((r) => ['violation', '311'].includes(alertGroupOf(r.item)) && digestPlace(r.item, lang).kind === 'block');
  const blocks = [...new Set(blockRows.map((r) => noDash(tidyCaps(digestPlace(r.item, lang).text))))];
  if (blocks.length > 0) {
    const g: AlertGroup = blockRows.every((r) => alertGroupOf(r.item) === '311') ? '311' : 'violation';
    const what = t(lang, `alerts.group.${g}.many` as Parameters<typeof t>[1]);
    const shown = blocks.slice(0, 3).join(' · ') + (blocks.length > 3 ? ` · ${t(lang, 'alerts.and_more', { n: blocks.length - 3 })}` : '');
    picks.push({
      kind: 'blocks',
      title: blocks.length === 1 ? t(lang, 'recap.blocks.line_one', { what: upperFirst(what) }) : t(lang, 'recap.blocks.line', { what: upperFirst(what), n: blocks.length }),
      body: `${shown}. ${t(lang, 'recap.blocks.body')}`,
      href: `${base}/lists/door-hanger`,
      linkLabel: t(lang, 'email.act.hanger'),
      rows: blockRows.map((r) => r.matchId),
    });
  }
  return picks;
}

function upperFirst(s: string): string {
  return s ? s[0].toLocaleUpperCase() + s.slice(1) : s;
}

/** Counts per kind, largest first (ties in a fixed order). */
export function recapCounts(rows: readonly RecapRow[]): Array<{ group: AlertGroup; count: number }> {
  const order: AlertGroup[] = ['permit', 'bid', 'violation', '311', 'storm', 'business', 'request', 'other'];
  const m = new Map<AlertGroup, number>();
  for (const r of rows) m.set(alertGroupOf(r.item), (m.get(alertGroupOf(r.item)) ?? 0) + 1);
  return [...m.entries()].map(([group, count]) => ({ group, count })).sort((a, b) => b.count - a.count || order.indexOf(a.group) - order.indexOf(b.group));
}

/** True on Monday from 7am to before noon in `tz`, when the step has not run for this member since Monday 00:00 local. */
export function recapDue(now: Date, tz: string, lastRecapAt: string | null | undefined): boolean {
  const w = wallClock(now.getTime(), tz);
  if (w.weekday !== 1 || w.hour < RECAP_START_HOUR || w.hour >= RECAP_END_HOUR) return false;
  const last = lastRecapAt ? Date.parse(lastRecapAt) : NaN;
  return !(Number.isFinite(last) && last >= weekStartMs(now, tz));
}

// ---- render ---------------------------------------------------------------------------------------------------------------------------

export interface RecapRenderOptions {
  businessName: string;
  rows: RecapRow[];
  appUrl: string;
  unsubscribeUrl: string;
  links: Record<RecapAction, string>;
  now: Date;
  lang?: Lang;
  homePlace: string | null;
  week: number | null;
  trialDay: number | null;
  trialDays?: number;
  /** The member already chose recap only: the footer offers every alert again instead. */
  recapOnly: boolean;
  /**
   * Round 44 (HOLLER_ACT_ON_CARD, lib/act/results.ts): "Your results this month" from the member's own answers. Absent (switch off, or no
   * answer this month): no line, and the recap is exactly what it was.
   */
  results?: ActResults | null;
}

const ts = (size: number, color: string, extra = '') => `font-family:${F.body};font-size:${size}px;line-height:1.5;color:${color};${extra}`;

export function renderRecap(o: RecapRenderOptions): Rendered {
  const lang: Lang = o.lang ?? 'en';
  const place = o.homePlace ? noDash(o.homePlace) : t(lang, 'alerts.you');
  const picks = recapPicks(o.rows, o.appUrl, lang);
  const counts = recapCounts(o.rows).slice(0, 3);
  const subject = picks.length > 0 ? t(lang, 'recap.subject', { place, n: picks.length }) : t(lang, 'recap.subject_plain', { place });
  const eyebrow = (o.week ? t(lang, 'recap.eyebrow', { n: o.week }) : t(lang, 'recap.eyebrow_plain')).toLocaleUpperCase(lang === 'es' ? 'es' : 'en-US');
  const h1 = picks.length > 0 ? t(lang, 'recap.h', { place }) : t(lang, 'recap.h_plain', { place });
  const label = (g: AlertGroup, n: number) => t(lang, `alerts.group.${g}.${n === 1 ? 'one' : 'many'}` as Parameters<typeof t>[1]);
  const pickLabel = (k: RecapPick['kind']) => t(lang, k === 'value' ? 'recap.pick.value' : k === 'street' ? 'recap.pick.street' : 'recap.pick.blocks');
  const trial = typeof o.trialDay === 'number' ? t(lang, 'alerts.trial_day', { n: o.trialDay, total: o.trialDays ?? TRIAL_DAYS }) : null;
  const modeLink = o.recapOnly ? { href: o.links.instant, label: t(lang, 'recap.all') } : { href: o.links.recap_only, label: t(lang, 'recap.only') };
  const settingsUrl = `${o.appUrl.replace(/\/$/, '')}/settings`;
  const fb: Array<[RecapAnswer, string]> = [['job', t(lang, 'recap.fb.job')], ['quote', t(lang, 'recap.fb.quote')], ['not_yet', t(lang, 'recap.fb.not_yet')]];

  const tiles = counts
    .map((c) => `<td class="h-quote" style="background:${C.paper};border-radius:8px;padding:10px 12px;vertical-align:top;width:33%"><div class="h-head" style="${ts(22, C.ink, 'font-weight:700')}">${c.count}</div><div class="h-meta" style="${ts(12, C.muted)}">${escapeHtml(label(c.group, c.count))}</div></td>`)
    .join('<td style="width:8px;font-size:0">&nbsp;</td>');
  // Round 44: the member's own results this month (only when they gave at least one answer).
  const r = o.results ?? null;
  const resultTiles: Array<[number, string]> = r
    ? [
        [r.onIt, t(lang, 'act.recap.on_it')],
        [r.quotes, t(lang, 'act.recap.quotes')],
        [r.jobs, r.amountUsd > 0 ? t(lang, 'act.recap.jobs_amount', { amount: formatMoney(r.amountUsd) }) : t(lang, 'act.recap.jobs')],
      ]
    : [];
  const resultsHtml = r
    ? `<div class="h-head" style="${ts(15, C.ink, 'font-weight:700;margin:0 0 8px 0')}">${escapeHtml(t(lang, 'act.recap.h'))}</div>` +
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:0 0 6px 0;border-collapse:separate"><tr>${resultTiles
        .map(([n, l]) => `<td class="h-quote" style="background:${C.paper};border-radius:8px;padding:10px 12px;vertical-align:top;width:33%"><div class="h-head" style="${ts(22, C.ink, 'font-weight:700')}">${n}</div><div class="h-meta" style="${ts(12, C.muted)}">${escapeHtml(l)}</div></td>`)
        .join('<td style="width:8px;font-size:0">&nbsp;</td>')}</tr></table>` +
      `<div class="h-meta" style="${ts(12, C.muted, 'margin:0 0 14px 0')}">${escapeHtml(t(lang, 'act.recap.note'))}</div>`
    : '';
  const picksHtml = picks
    .map((p, i) =>
      `<div role="listitem" style="margin:0 0 10px 0">${cardTableHtml(
        `<div class="h-meta" style="${ts(12, C.muted)}">${i + 1} · ${escapeHtml(pickLabel(p.kind))}</div>` +
          `<div class="h-head" style="${ts(16, C.ink, 'font-weight:700;margin:2px 0 0 0')}">${escapeHtml(p.title)}</div>` +
          (p.body ? `<div class="h-why" style="${ts(14, C.ink, 'margin:4px 0 0 0')}">${escapeHtml(p.body)}</div>` : '') +
          `<div style="margin:6px 0 0 0"><a class="h-link" href="${escapeHtml(p.href)}" style="${S.link};font-size:15px;font-weight:600">${escapeHtml(p.linkLabel)}</a></div>`,
      )}</div>`,
    )
    .join('');
  const fbHtml =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:14px 0 0 0;border-collapse:separate"><tr><td class="h-quote" style="background:${C.paper};border-radius:8px;padding:12px 14px">` +
    `<div class="h-head" style="${ts(15, C.ink, 'font-weight:600')}">${escapeHtml(t(lang, 'recap.fb.q'))}</div>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0 0;border-collapse:separate"><tr>` +
    fb.map(([a, l]) => `<td class="h-btn" style="background:${C.surface};border:1px solid ${C.lineStrong};border-radius:8px;padding:10px 14px"><a href="${escapeHtml(o.links[a])}" style="display:block;font-family:${F.body};font-size:15px;font-weight:600;line-height:18px;color:${C.ink};text-decoration:none">${escapeHtml(l)}</a></td>`).join('<td style="width:6px;font-size:0">&nbsp;</td>') +
    `</tr></table><div class="h-meta" style="${ts(12, C.muted, 'margin:8px 0 0 0')}">${escapeHtml(t(lang, 'recap.fb.note'))}</div></td></tr></table>`;
  const html =
    digestDarkModeCss() +
    wrapOpen(560, lang, true) +
    `<p class="h-link" style="margin:0 0 6px 0;${S.eyebrow}">${escapeHtml(eyebrow)}</p>` +
    `<h1 class="h-h1" style="${S.h1};font-size:23px;margin:0 0 12px 0">${escapeHtml(h1)}</h1>` +
    (tiles ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;margin:0 0 14px 0;border-collapse:separate"><tr>${tiles}</tr></table>` : '') +
    resultsHtml +
    (picks.length ? `<div class="h-head" style="${ts(15, C.ink, 'font-weight:700;margin:0 0 8px 0')}">${escapeHtml(t(lang, 'recap.first.h'))}</div><div role="list" style="margin:0;padding:0">${picksHtml}</div>` : '') +
    `<p style="margin:6px 0 0 0"><a class="h-link" href="${escapeHtml(o.appUrl)}" style="${S.link};font-size:15px">${escapeHtml(t(lang, 'email.open_feed'))}</a></p>` +
    fbHtml +
    (o.recapOnly ? `<p class="h-meta" style="${ts(13, C.muted, 'margin:12px 0 0 0')}">${escapeHtml(t(lang, 'recap.only_note'))}</p>` : '') +
    `<p class="h-small" style="${S.small};line-height:1.6;margin:16px 0 0 0">${escapeHtml([t(lang, 'alerts.honesty.opening'), trial].filter(Boolean).join(' '))} ` +
    `<a class="h-link" href="${escapeHtml(modeLink.href)}" style="${S.mutedLink}">${escapeHtml(modeLink.label)}</a> &middot; <a class="h-link" href="${escapeHtml(settingsUrl)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'alerts.settings'))}</a> &middot; <a class="h-link" href="${escapeHtml(o.unsubscribeUrl)}" style="${S.mutedLink}">${escapeHtml(t(lang, 'email.footer.off'))}</a></p>` +
    `<p class="h-small" style="${S.small};margin:12px 0 0 0">${escapeHtml(t(lang, 'email.footer.why'))}${contactHtml(lang, true)}</p>` +
    '</div>' +
    postalFooterHtml(lang) +
    WRAP_CLOSE;
  const text =
    `${eyebrow}\n\n${h1}\n\n` +
    (counts.length ? counts.map((c) => `${c.count} ${label(c.group, c.count)}`).join(' · ') + '\n\n' : '') +
    (r ? `${t(lang, 'act.recap.h')}\n${resultTiles.map(([n, l]) => `${n} ${l}`).join(' · ')}\n${t(lang, 'act.recap.note')}\n\n` : '') +
    (picks.length ? `${t(lang, 'recap.first.h')}\n\n` + picks.map((p, i) => `${i + 1}. ${pickLabel(p.kind)}\n${p.title}\n${p.body ? `${p.body}\n` : ''}${p.linkLabel}: ${p.href}`).join('\n\n') + '\n\n' : '') +
    `${t(lang, 'email.open_feed')}: ${o.appUrl}\n\n` +
    `${t(lang, 'recap.fb.q')}\n` +
    fb.map(([a, l]) => `${l}: ${o.links[a]}`).join('\n') +
    `\n${t(lang, 'recap.fb.note')}\n\n` +
    (o.recapOnly ? `${t(lang, 'recap.only_note')}\n\n` : '') +
    `${[t(lang, 'alerts.honesty.opening'), trial].filter(Boolean).join(' ')}\n${modeLink.label}: ${modeLink.href}\n${t(lang, 'alerts.settings')}: ${settingsUrl}\n\n` +
    `${t(lang, 'email.footer.why')}\n${t(lang, 'email.footer.off')}: ${o.unsubscribeUrl}\n${contactText(lang)}\n${postalFooterText(lang)}\n`;
  return { subject, html, text };
}

// ---- the sender -----------------------------------------------------------------------------------------------------------------------

type DbError = { code?: string | null; message?: string | null } | null;
type Result<T> = PromiseLike<{ data: T | null; error: DbError }>;
interface Query<T> extends Result<T> {
  select(cols: string): Query<T>;
  eq(col: string, v: unknown): Query<T>;
  in(col: string, v: unknown[]): Query<T>;
  gte(col: string, v: string): Query<T>;
  not(col: string, op: string, v: null): Query<T>;
  order(col: string, o?: { ascending?: boolean }): Query<T>;
  range(a: number, b: number): Query<T>;
  limit(n: number): Query<T>;
  update(patch: Record<string, unknown>): Query<T>;
}

export interface RecapDeps {
  db: { from(table: string): unknown };
  now: Date;
  siteUrl: string;
  secret: string;
  emailOf: (userId: string) => Promise<string | null>;
  send: (msg: { to: string; subject: string; html: string; text: string; headers: Record<string, string>; idempotencyKey: string }) => Promise<
    { skipped: true } | { skipped?: false; ok: true } | { skipped?: false; ok: false }
  >;
  cap: number;
  outOfTime: () => boolean;
  /** Round 44: HOLLER_ACT_ON_CARD is on (the results line). Absent: off. */
  act?: boolean;
}

export interface RecapCounts {
  candidates: number;
  due: number;
  sent: number;
  skipped_empty: number;
  skipped_check_failed: number;
  skipped_no_email_provider: number;
  failed: number;
  capped: number;
  error?: string;
}

interface RecapProfile extends NotifyProfile {
  user_id: string;
  business_name: string;
  created_at: string | null;
  categories?: string[] | null;
  plan?: string | null;
  zip?: string | null;
  city?: string | null;
  state?: string | null;
  alert_mode?: string | null;
  last_recap_at?: string | null;
}

const BASE = 'user_id, business_name, categories, plan, alert_email, subscription_status, trial_ends_at, last_notified_at, email_verified_at, created_at, zip, city, state';
const RECAP_COLS = 'alert_mode, last_recap_at';
const isMissingColumn = (e: DbError) => !!e && (e.code === '42703' || e.code === 'PGRST204' || /does not exist|could not find/i.test(e.message ?? ''));

export const RECAP_MATCH_SELECT = `id, created_at, status, alert_hold, signal:holler_signals(id, source, kind, title, summary, url, city, state, lat, lon, occurred_at, severity, categories, expires_at, subtype:data->>subtype, approxLocation:data->>approxLocation, loc:data->>loc, ${DEADLINE_SELECT}, ${VALUE_SELECT}, bidBuyer:data->>buyer)`;

async function readCandidates(db: RecapDeps['db']): Promise<{ rows: RecapProfile[]; error?: string }> {
  for (const cols of [`${BASE}, ${RECAP_COLS}, ${STORE_PROFILE_COLUMNS}`, `${BASE}, ${RECAP_COLS}`]) {
    const rows: RecapProfile[] = [];
    let failed: DbError = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, error } = await (db.from('holler_profiles') as Query<RecapProfile[]>)
        .select(cols)
        .eq('alert_email', true)
        .not('email_verified_at', 'is', null)
        .in('subscription_status', ['trialing', 'active'])
        .order('user_id', { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) {
        failed = error;
        break;
      }
      rows.push(...(data ?? []));
      if ((data ?? []).length < PAGE) break;
    }
    if (!failed) return { rows };
    // The recap columns are migration 0045: without them nothing can be stamped, so nothing is sent.
    if (/alert_mode|last_recap_at/.test(failed.message ?? '')) return { rows: [], error: 'not_ready' };
    if (!isMissingColumn(failed)) return { rows: [], error: 'profiles_failed' };
  }
  return { rows: [], error: 'not_ready' };
}

async function readLanguages(db: RecapDeps['db'], ids: string[]): Promise<Map<string, Lang>> {
  const out = new Map<string, Lang>();
  try {
    for (const part of chunk(ids)) {
      const { data, error } = await (db.from('holler_profiles') as Query<Array<{ user_id?: string; language?: unknown }>>).select('user_id, language').in('user_id', part);
      if (error) break;
      for (const r of data ?? []) if (r && typeof r.user_id === 'string') out.set(r.user_id, parseLang(r.language));
    }
  } catch {
    out.clear();
  }
  return out;
}

interface RecapSignal {
  id?: number;
  source?: string | null;
  kind: string;
  title: string;
  summary?: string | null;
  url?: string | null;
  city?: string | null;
  state?: string | null;
  lat?: number | null;
  lon?: number | null;
  occurred_at: string;
  severity?: number | null;
  categories?: string[] | null;
  expires_at?: string | null;
  subtype?: string | null;
  approxLocation?: string | null;
  loc?: string | null;
  jobValue?: string | null;
  dueDate?: string | null;
  bidBuyer?: string | null;
}

/** The member's alert-worthy matches of the last 7 days, as recap rows. Null when the read failed. */
export async function readRecapRows(db: RecapDeps['db'], p: RecapProfile, now: Date): Promise<RecapRow[] | null> {
  try {
    const since = new Date(now.getTime() - RECAP_DAYS * DAY_MS).toISOString();
    const { data, error } = await (db.from('holler_matches') as Query<Array<{ id: number; status?: string | null; alert_hold?: unknown; signal: RecapSignal | RecapSignal[] | null }>>)
      .select(RECAP_MATCH_SELECT)
      .eq('user_id', p.user_id)
      .in('status', ['new', 'saved', 'done'])
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(MAX_MATCHES);
    if (error || !Array.isArray(data)) return null;
    const trades = matchScope({ categories: p.categories ?? null, lat: null, lon: null, state: null, plan: p.plan ?? null, subscription_status: p.subscription_status, plan_source: p.plan_source ?? null, store_expires_at: p.store_expires_at ?? null }).categories;
    const out: RecapRow[] = [];
    for (const m of dropHiddenBids(data, undefined, now.getTime())) {
      const s = Array.isArray(m.signal) ? m.signal[0] : m.signal;
      if (!s || holdOf(m)) continue;
      const label = demoteExpired(labelForMember({ ...recordLabelInput(s), categories: s.categories }, trades), deadlineOf(s), now.getTime());
      if (!isAlertLabel(label)) continue;
      out.push({
        matchId: m.id,
        signalId: typeof s.id === 'number' ? s.id : null,
        jobValue: jobValueOf({ jobValue: s.jobValue, summary: s.summary }),
        item: { kind: s.kind, matchId: m.id, source: s.source ?? null, subtype: s.subtype ?? null, title: s.title, summary: s.summary ?? null, place: [s.city, s.state].filter(Boolean).join(', ') || null, occurredAt: s.occurred_at, sourceUrl: s.url ?? null, label, jobValue: s.jobValue ?? null },
      });
    }
    return out;
  } catch {
    return null;
  }
}

export async function sendWeeklyRecaps(deps: RecapDeps): Promise<RecapCounts> {
  const counts: RecapCounts = { candidates: 0, due: 0, sent: 0, skipped_empty: 0, skipped_check_failed: 0, skipped_no_email_provider: 0, failed: 0, capped: 0 };
  try {
    const read = await readCandidates(deps.db);
    if (read.error) return { ...counts, error: read.error };
    const nowMs = deps.now.getTime();
    counts.candidates = read.rows.length;
    const due = read.rows
      .filter((p) => decideNotify(p, deps.now, 0).ok)
      .filter((p) => {
        const created = p.created_at ? Date.parse(p.created_at) : NaN;
        return Number.isFinite(created) && nowMs - created >= RECAP_DAYS * DAY_MS;
      })
      .filter((p) => recapDue(deps.now, memberTimeZone(p.state), p.last_recap_at))
      .sort((a, b) => a.user_id.localeCompare(b.user_id));
    counts.due = due.length;
    const langs = due.length ? await readLanguages(deps.db, due.map((p) => p.user_id)) : new Map<string, Lang>();
    for (const p of due) {
      if (counts.sent >= deps.cap) {
        counts.capped = due.length - due.indexOf(p);
        break;
      }
      if (deps.outOfTime()) break;
      const rows = await readRecapRows(deps.db, p, deps.now);
      if (rows === null) {
        counts.skipped_check_failed++;
        continue;
      }
      const stamp = async () => {
        const { error } = await (deps.db.from('holler_profiles') as Query<null>).update({ last_recap_at: deps.now.toISOString() }).eq('user_id', p.user_id);
        if (error) counts.failed++;
      };
      if (rows.length === 0) {
        counts.skipped_empty++;
        await stamp();
        continue;
      }
      const lang = langs.get(p.user_id) ?? 'en';
      // The business a valued permit names (the "largest job value" pick): one read of this member's own contacts for at most 20 permits.
      // Any failure leaves the line out.
      try {
        const valued = rows.filter((r) => typeof r.jobValue === 'number' && typeof r.item.source === 'string').slice(0, 20);
        if (valued.length > 0) {
          const found = await loadMemberContacts({ db: deps.db as Parameters<typeof loadMemberContacts>[0]['db'], userId: p.user_id, signalIds: valued.map((r) => r.signalId).filter((n): n is number => typeof n === 'number') });
          for (const r of valued) {
            const c = typeof r.signalId === 'number' ? emailContact({ source: r.item.source ?? '', kind: r.item.kind }, found.get(r.signalId), lang) : null;
            if (c) r.item.contact = c;
          }
        }
      } catch {
        // no contact line
      }
      const to = await deps.emailOf(p.user_id).catch(() => null);
      if (!to) {
        counts.failed++;
        continue;
      }
      const unsubscribeUrl = `${deps.siteUrl}/api/cron/notify/unsubscribe?t=${encodeURIComponent(signUnsubscribeToken(p.user_id, deps.secret))}`;
      const links = Object.fromEntries(RECAP_ACTIONS.map((a) => [a, recapLink(deps.siteUrl, a, p.user_id, deps.secret, deps.now)])) as Record<RecapAction, string>;
      const created = p.created_at ? Date.parse(p.created_at) : NaN;
      const results = deps.act ? await readActResults(deps.db, p.user_id, deps.now, memberTimeZone(p.state)) : null;
      const mail = renderRecap({
        businessName: p.business_name,
        rows,
        appUrl: `${deps.siteUrl}/app`,
        unsubscribeUrl,
        links,
        now: deps.now,
        lang,
        homePlace: p.zip ?? p.city ?? null,
        week: Number.isFinite(created) ? Math.floor((nowMs - created) / (7 * DAY_MS)) + 1 : null,
        trialDay: trialDayOf(p, deps.now, TRIAL_DAYS),
        trialDays: TRIAL_DAYS,
        recapOnly: p.alert_mode === 'recap_only',
        ...(results ? { results } : {}),
      });
      const res = await deps.send({
        to,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        idempotencyKey: `holler-recap-${p.user_id}-${new Date(weekStartMs(deps.now, memberTimeZone(p.state))).toISOString().slice(0, 10)}`,
      });
      if ('skipped' in res && res.skipped) {
        counts.skipped_no_email_provider++;
        break;
      }
      if (!('ok' in res) || !res.ok) {
        counts.failed++;
        continue;
      }
      counts.sent++;
      await stamp();
    }
    return counts;
  } catch (e) {
    console.error('[notify] weekly recap failed', e instanceof Error ? e.name : 'unknown');
    return { ...counts, error: 'failed' };
  }
}
