import type { SupabaseClient } from '@supabase/supabase-js';
import type { SendEmailInput, SendEmailResult } from '@/lib/email';
import { lifecycleUnsubUrl } from '@/lib/lifecycle/unsub';
import { tradeInSentence, tradeLabel } from '@/lib/check/trades';
import { lowerFirst, parseLang, type Lang } from '@/lib/i18n';
import type { PreviewProfile } from '@/lib/preview/recent';
import type { WaitCounts } from './counts';
import { decideWaiting } from './decide';
import { renderAreaLive, renderWaitingWelcome } from './emails';
import { WAITING_COLUMNS, activateWaiting, isMissingTable, isPlaceholderEnd, placeholderEnd, startedTrialEnd, type WaitingRow } from './state';

/**
 * Round 38: the waiting trial's job, run inside the existing hourly lifecycle cron (/api/cron/lifecycle) while HOLLER_TRIAL_WAITS_ENABLED is on.
 * No new pg_cron job. Cells change only when the site is deployed (lib/check/cells-data.ts), so each run compares the member's CURRENT trade and
 * ZIP against the CURRENT cell table; running it hourly rather than daily costs one small read and starts a trial within the hour of a deploy.
 *
 * For every waiting member (holler_trial_waiting.started_at null):
 *   - no profile any more (the account was deleted): the row is removed;
 *   - the area is live for one of their trades now: the trial starts (activateWaiting) with its full length from this moment;
 *   - otherwise: the placeholder end is put back if it was lost, and the ONE welcome email is sent when the address is confirmed.
 * For every member whose trial started but whose "your area is live" email is not sent (started in the last 7 days): that email goes once.
 * Idempotent: the start is a guarded claim; each email is claimed (welcome_sent_at / live_sent_at set where null) before it is sent, kept on an
 * ambiguous send (at most one email) and given back only when the provider clearly refused it. Same-key retries go to the provider with an
 * idempotency key. A member who opted out of the lifecycle emails (holler_lifecycle_sends kind 'optout', the link in the emails) gets no email
 * and still has their trial started: the start is account state, the email is a courtesy.
 */
type Db = Pick<SupabaseClient, 'from' | 'auth'>;

export const MAX_WAITING_PER_RUN = 300;
/** The waiting pass stops starting new members after this long; the next hourly run takes the rest. The lifecycle emails get the remainder of their own 50 s. */
export const WAIT_BUDGET_MS = 15_000;
/** A started trial whose live email did not go (unconfirmed address, provider off) is retried for this long, then left. */
export const LIVE_EMAIL_RETRY_DAYS = 7;

export interface WaitSummary {
  ok: true;
  dry: boolean;
  considered: number;
  started: number;
  start_failed: number;
  welcome_sent: number;
  live_sent: number;
  skipped_unverified: number;
  skipped_opted_out: number;
  skipped_no_email: number;
  skipped_no_provider: number;
  orphans_removed: number;
  placeholder_restored: number;
  send_unknown: number;
  failed: number;
  /** True when the budget ran out: the members not reached are taken by the next hourly run. */
  budget_hit?: boolean;
  /** Dry runs only: who would get what. */
  would?: { user_id: string; action: 'start' | 'welcome' | 'live_email' }[];
}

export interface WaitRunDeps {
  admin: Db;
  send: (input: SendEmailInput) => Promise<SendEmailResult>;
  siteUrl: string;
  /** CRON_SECRET: signs the stop-these-emails link. */
  secret: string;
  now?: Date;
  dry?: boolean;
  /** The real counts for a member (lib/trial-wait/counts.ts loadWaitCounts). Null: no count sentence. */
  counts: (profile: PreviewProfile, now: Date) => Promise<WaitCounts | null>;
  /** The funnel step trial_start. */
  track?: (userId: string) => Promise<void>;
  /** Wall-clock budget; past it no new member is started (default WAIT_BUDGET_MS). */
  budgetMs?: number;
  /** Wall clock in ms, for tests. */
  clock?: () => number;
}

interface ProfileRow {
  user_id: string;
  business_name: string | null;
  zip: string | null;
  city: string | null;
  state: string | null;
  lat: number | null;
  lon: number | null;
  radius_mi: number | null;
  categories: string[] | null;
  plan?: string | null;
  extra_areas?: unknown;
  keywords?: unknown;
  subscription_status: string;
  email_verified_at: string | null;
  language?: string | null;
  trial_ends_at: string;
  created_at: string;
}

const PROFILE_COLUMNS =
  'user_id, business_name, zip, city, state, lat, lon, radius_mi, categories, plan, extra_areas, keywords, subscription_status, email_verified_at, language, trial_ends_at, created_at';

const empty = (dry: boolean): WaitSummary => ({
  ok: true, dry, considered: 0, started: 0, start_failed: 0, welcome_sent: 0, live_sent: 0, skipped_unverified: 0, skipped_opted_out: 0,
  skipped_no_email: 0, skipped_no_provider: 0, orphans_removed: 0, placeholder_restored: 0, send_unknown: 0, failed: 0,
});

const tradeWord = (trade: string, lang: Lang): string => (lang === 'en' ? tradeInSentence(tradeLabel(trade, 'en')) : lowerFirst(tradeLabel(trade, lang)));

function previewProfileOf(p: ProfileRow): PreviewProfile {
  return {
    categories: p.categories ?? [],
    lat: p.lat,
    lon: p.lon,
    state: p.state,
    radius_mi: p.radius_mi,
    plan: p.plan ?? null,
    subscription_status: p.subscription_status,
    extra_areas: p.extra_areas,
    keywords: null,
  } as PreviewProfile;
}

const placeOf = (p: ProfileRow): string => (p.city && p.state ? `${p.city}, ${p.state}` : (p.zip ?? ''));

export async function runWaitingTrials(deps: WaitRunDeps): Promise<WaitSummary | { ok: true; skipped: 'not_migrated' }> {
  const now = deps.now ?? new Date();
  const dry = !!deps.dry;
  const s = empty(dry);
  if (dry) s.would = [];
  const { admin } = deps;
  const base = deps.siteUrl.replace(/\/$/, '');

  const cutoff = new Date(now.getTime() - LIVE_EMAIL_RETRY_DAYS * 86_400_000).toISOString();
  const { data: rowsData, error } = await admin
    .from('holler_trial_waiting')
    .select(WAITING_COLUMNS)
    .or(`started_at.is.null,and(live_sent_at.is.null,started_at.gte.${cutoff})`)
    .order('waiting_since', { ascending: true })
    .limit(MAX_WAITING_PER_RUN);
  if (error) {
    if (isMissingTable(error)) return { ok: true, skipped: 'not_migrated' };
    throw new Error(`waiting: ${error.code ?? 'read failed'}`);
  }
  const rows = (rowsData ?? []) as WaitingRow[];
  s.considered = rows.length;
  if (rows.length === 0) return s;

  const ids = rows.map((r) => r.user_id);
  const profiles = new Map<string, ProfileRow>();
  const { data: profData, error: pErr } = await admin.from('holler_profiles').select(PROFILE_COLUMNS).in('user_id', ids);
  if (pErr) throw new Error(`waiting profiles: ${pErr.code ?? 'read failed'}`);
  for (const p of (profData ?? []) as ProfileRow[]) profiles.set(p.user_id, p);

  const optedOut = new Set<string>();
  const { data: oData } = await admin.from('holler_lifecycle_sends').select('user_id').in('user_id', ids).eq('kind', 'optout');
  for (const o of (oData ?? []) as { user_id: string }[]) optedOut.add(o.user_id);

  const emails = new Map<string, Promise<string | null>>();
  const emailOf = (id: string) => {
    let p = emails.get(id);
    if (!p) {
      p = Promise.resolve(admin.auth.admin.getUserById(id)).then(
        ({ data, error: e }) => (e ? null : (data?.user?.email ?? null)),
        () => null,
      );
      emails.set(id, p);
    }
    return p;
  };

  /** Claim the email column, send, keep the claim unless the provider clearly refused. */
  async function sendOnce(row: WaitingRow, column: 'welcome_sent_at' | 'live_sent_at', kind: 'welcome' | 'live', p: ProfileRow, lang: Lang, started: string | null): Promise<void> {
    if (optedOut.has(row.user_id)) {
      s.skipped_opted_out++;
      return;
    }
    if (!p.email_verified_at) {
      s.skipped_unverified++;
      return;
    }
    if (dry) {
      s.would!.push({ user_id: row.user_id, action: kind === 'welcome' ? 'welcome' : 'live_email' });
      return;
    }
    const address = await emailOf(row.user_id);
    if (!address) {
      s.skipped_no_email++;
      return;
    }
    const { data: claimed, error: cErr } = await admin.from('holler_trial_waiting').update({ [column]: now.toISOString() }).eq('user_id', row.user_id).is(column, null).select('user_id');
    if (cErr || !Array.isArray(claimed) || claimed.length === 0) return; // another run holds it, or it is already sent
    const giveBack = async () => {
      try {
        await admin.from('holler_trial_waiting').update({ [column]: null }).eq('user_id', row.user_id);
      } catch {
        // the next run tries again
      }
    };
    try {
      const unsub = lifecycleUnsubUrl(base, row.user_id, deps.secret, now.getTime());
      const common = {
        lang,
        businessName: p.business_name || (lang === 'en' ? 'your business' : 'su negocio'),
        place: placeOf(p),
        trade: tradeWord(row.trade, lang),
        buttonUrl: kind === 'welcome' ? `${base}/app/settings` : `${base}/app`,
        unsubscribeUrl: unsub,
      };
      const mail =
        kind === 'welcome'
          ? renderWaitingWelcome({ ...common, counts: await deps.counts(previewProfileOf(p), now).catch(() => null) })
          : renderAreaLive({ ...common, startedAt: started as string, endsAt: startedTrialEnd(started as string) });
      const input: SendEmailInput = {
        to: address,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        idempotencyKey: `trialwait:${row.user_id}:${kind}`,
      };
      let res: SendEmailResult | null = null;
      try {
        res = await deps.send(input);
      } catch {
        res = null;
      }
      if (res && 'skipped' in res && res.skipped) {
        await giveBack();
        s.skipped_no_provider++;
        return;
      }
      if (res && 'ok' in res && res.ok) {
        if (kind === 'welcome') s.welcome_sent++;
        else s.live_sent++;
        return;
      }
      if (res && 'ok' in res && !res.ok && res.notSent === true) {
        await giveBack();
        s.failed++;
        return;
      }
      // Ambiguous (a throw, a 5xx, a conflict): the provider may have it. One retry with the same idempotency key, then keep the claim.
      try {
        const again = await deps.send(input);
        if ('ok' in again && again.ok) {
          if (kind === 'welcome') s.welcome_sent++;
          else s.live_sent++;
          return;
        }
      } catch {
        // kept as sent
      }
      s.send_unknown++;
    } catch (e) {
      console.error('[trial-wait] email failed', kind, e instanceof Error ? e.message : 'unknown');
      await giveBack();
      s.failed++;
    }
  }

  const clock = deps.clock ?? Date.now;
  const t0 = clock();
  const budget = deps.budgetMs ?? WAIT_BUDGET_MS;
  for (const row of rows) {
    if (clock() - t0 > budget) {
      s.budget_hit = true;
      break;
    }
    const p = profiles.get(row.user_id);
    const lang = parseLang(p?.language);
    try {
      if (row.started_at !== null) {
        // The trial started; its "your area is live" email is still due.
        if (p && row.live_sent_at === null) await sendOnce(row, 'live_sent_at', 'live', p, lang, row.started_at);
        continue;
      }
      if (!p) {
        if (!dry) {
          const { error: dErr } = await admin.from('holler_trial_waiting').delete().eq('user_id', row.user_id).is('started_at', null);
          if (!dErr) s.orphans_removed++;
        } else s.orphans_removed++;
        continue;
      }
      if (p.subscription_status !== 'trialing') continue; // paying or canceled: not a waiting trial, left alone
      const d = decideWaiting(p);
      if (d.live) {
        if (dry) {
          s.would!.push({ user_id: row.user_id, action: 'start' });
          s.started++;
          continue;
        }
        const r = await activateWaiting(admin, row.user_id, now, { track: deps.track });
        if (r === 'started') {
          s.started++;
          const fresh = await admin.from('holler_trial_waiting').select('started_at').eq('user_id', row.user_id).maybeSingle();
          const startedAt = (fresh.data as { started_at?: string | null } | null)?.started_at ?? null;
          if (startedAt) await sendOnce({ ...row, started_at: startedAt }, 'live_sent_at', 'live', p, lang, startedAt);
        } else if (r === 'failed') s.start_failed++;
        continue;
      }
      // Still waiting: keep the placeholder (a lost write must never let the placeholder fall back to a 30-day end).
      if (!isPlaceholderEnd(p.trial_ends_at, now) && !dry) {
        const { data: fixed } = await admin
          .from('holler_profiles')
          .update({ trial_ends_at: placeholderEnd(p.created_at) })
          .eq('user_id', row.user_id)
          .eq('subscription_status', 'trialing')
          .is('stripe_subscription_id', null)
          .select('user_id');
        if (Array.isArray(fixed) && fixed.length > 0) s.placeholder_restored++;
      }
      if (row.welcome_sent_at === null) await sendOnce(row, 'welcome_sent_at', 'welcome', p, lang, null);
    } catch (e) {
      console.error('[trial-wait] member failed', e instanceof Error ? e.message : 'unknown');
      s.failed++;
    }
  }
  return s;
}
