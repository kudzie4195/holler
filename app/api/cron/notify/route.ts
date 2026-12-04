import { createAdminClient } from '@/lib/supabase/admin';
import { env, siteUrl } from '@/lib/env';
import { track } from '@/lib/analytics/server';
import {
  chunk,
  planNotify,
  type PlanProfile,
  renderDigest,
  sendEmail,
  signUnsubscribeToken,
  type DigestItem,
} from '@/lib/email';
import { isCronAuthorized } from '@/lib/email/cron-auth';
import { MAX_ITEMS_IN_DIGEST } from '@/lib/email/digest-cap';
import { HOLLER_REQUEST_SOURCE, isEndedRequest } from '@/lib/signals/request-visibility';
import { requestTextByPublicId } from '@/lib/requests/details';
import { residentFirst } from '@/lib/requests/resident-first';
import { requestsV2Enabled } from '@/lib/requests/v2-switch';
import { loadMemberContacts } from '@/lib/outreach/loader';
import { emailContact, mayHaveContacts, namedContact } from '@/lib/outreach/plan';
import { LOOKUP_CALL_TIMEOUT_MS, LOOKUP_START_CUTOFF_MS, lookupForCards, lookupSettings, newBudget } from '@/lib/enrich/business-lookup';
import { notesFor, rankSignals, scoresFor } from '@/lib/ai';
import { matchScope } from '@/lib/plan/scope';
import { markAlertsEmailed } from '@/lib/moat/log';
import { pushNewMatches } from '@/lib/push/notify';
import { approxLocationNote, hasApproxLocation } from '@/lib/signals/approx-location';
import { MANAGER_SELECT } from '@/lib/signals/managed-by';
import { bidCardLine } from '@/lib/signals/bid-card';
import { SAM_SELECT, hasSetAsideLine, samCardLine, samOpenerField } from '@/lib/signals/sam-notice';
import { dropHiddenBids } from '@/lib/signals/bid-sources';
import { tradeForRecord } from '@/lib/signals/brief';
import { dedupeByAlert } from '@/lib/signals/alert-dedupe';
import { missingStoreColumn, STORE_PROFILE_COLUMNS } from '@/lib/storebilling/source';
import { VALUE_SELECT } from '@/lib/signals/permit-value';
import { isStageUpdate, STAGE_SELECT } from '@/lib/signals/stage';
import { WEATHER_SELECT, weatherCardFields, weatherFactsOf } from '@/lib/signals/weather-hazard';
import { DEADLINE_SELECT, deadlineOf, demoteExpired, isAlertLabel, labelForMember, recordLabelInput, type OpportunityLabel } from '@/lib/signals/lead-rules';
import { feedScoreFor, hasNamedContact, orderByLabelScore } from '@/lib/signals/score';
import { parseLang, type Lang } from '@/lib/i18n';
import { holdOf, missingHoldColumn } from '@/lib/signals/alert-gate';
import { quietWeekEnabled, sendQuietWeek, type QuietWeekCounts } from '@/lib/email/quiet-week';
import { activeSeasons, centreTimeZone, firstDigestThisWeek, seasonEmailEnabled, seasonLines, type SeasonLine } from '@/lib/season/active';
import { alertCardsV2Enabled, alertProTimingEnabled, weeklyRecapEnabled } from '@/lib/email/alert-switches';
import { renderAlertV2, trialDayOf, type AlertV2Item, type StillOpenBid } from '@/lib/email/alert-v2';
import { homePlaceOf, itemExtras, memberAreaPoints, memberKeywords, readAllRecapOnly, readMemberAreas, readRecapOnly, readStillOpen, type MemberArea } from '@/lib/email/alert-v2-data';
import { soloBatchDecision } from '@/lib/email/alert-timing';
import { memberTimeZone } from '@/lib/email/member-time';
import { sendWeeklyRecaps, type RecapCounts } from '@/lib/email/weekly-recap';
import { effectiveTier } from '@/lib/plan/limits';
import { TRIAL_DAYS } from '@/lib/auth/membership';
import { actOnCardEnabled } from '@/lib/act/switch';
import { readBidReminders, stampBidReminders, type BidReminder } from '@/lib/act/reminders';

export const maxDuration = 60;

const MAX_USERS_PER_RUN = 150;
// PostgREST caps a response at 1000 rows, so read in pages of 1000 and stop after MAX_PAGES (newest first).
const PAGE_SIZE = 1000;
const MAX_PAGES = 15;
/** Round 40 (HOLLER_ALERT_CARDS_V2): the most matches one redesigned email is built from (two full cards per kind, the rest as one line). */
const V2_MAX_ITEMS = 60;

interface SignalRow {
  id?: number;
  source?: string | null;
  external_id?: string | null;
  expires_at?: string | null;
  kind: string;
  title: string;
  summary?: string | null;
  url: string | null;
  city: string | null;
  state: string | null;
  occurred_at: string;
  subtype?: string | null;
  /** data->>approxLocation ('true' when the point is a city-centre stand-in): no distance is shown for it. */
  approxLocation?: string | null;
  severity?: number | null;
  /** The point, for the label rules that need it (lead-rules recordLabelInput). Never mailed. */
  lat?: number | null;
  lon?: number | null;
  /** The record's trades and any published fix-by or due date, for the opportunity label and deadline (lib/signals/lead-rules.ts). */
  categories?: string[] | null;
  deadline?: string | null;
  /** City open bids only: data.buyer. */
  bidBuyer?: string | null;
  /** Federal notices only: data.setAside (lib/signals/sam-notice.ts SAM_SELECT). */
  samSetAside?: string | null;
  /** NYC no-heat rows only: data.managerName and data.managerRole (company names only). */
  managerName?: string | null;
  managerRole?: string | null;
  /** County-level weather alerts: data.loc and data.alertId (one alert is stored once per county). */
  loc?: string | null;
  alertId?: string | null;
  /** Permits: data.jobValue (text form). */
  jobValue?: string | null;
  /** Permits: data.permitStage and data.permitStageAt (STAGE_SELECT). */
  permitStage?: string | null;
  permitStageAt?: string | null;
  permitStageUpdate?: string | null;
  /** Round 33: WEATHER_SELECT aliases (an NWS alert's CAP hail size and gust, text form). Read only while HOLLER_HAIL_ROUTING_ENABLED is on. */
  maxHailSizeIn?: string | null;
  maxWindGustMph?: string | null;
  dueDate?: string | null;
  fixBy?: string | null;
  responseDeadline?: string | null;
}
interface MatchRow {
  id: number;
  user_id: string;
  created_at: string;
  /** Round 40: read only while HOLLER_ALERT_CARDS_V2 is on (the card's distance). */
  distance_mi?: number | null;
  /** Feed-only reason (migration 0027, lib/signals/alert-gate.ts). Absent before 0027. A held match is never emailed. */
  alert_hold?: string | null;
  signal: SignalRow | SignalRow[] | null;
}
interface ProfileRow extends PlanProfile {
  business_name: string;
  categories?: string[] | null;
  plan?: string | null;
}

const PROFILE_COLUMNS: string = 'user_id, business_name, categories, plan, alert_email, subscription_status, trial_ends_at, last_notified_at, email_verified_at, created_at';
// Migration 0020 adds the store columns (a lapsed store plan is not emailed). Before it, the read retries without them.
const PROFILE_COLUMNS_0020: string = `${PROFILE_COLUMNS}, ${STORE_PROFILE_COLUMNS}`;

export async function GET(req: Request) {
  if (!isCronAuthorized(req, env.CRON_SECRET)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const started = Date.now();
  const now = new Date();
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return Response.json({ error: 'not_configured' }, { status: 503 });
  }

  // Round 40: the three alert-email switches (lib/email/alert-switches.ts). All off (the default): every read, write and email below is
  // exactly what it was before round 40 (tests/email/r40-switches-off.test.ts holds the snapshot).
  const cardsV2 = alertCardsV2Enabled();
  // Round 47 (HOLLER_REQUESTS_V2): resident requests first in the alert email, labelled. Read once per run.
  const requestsOn = requestsV2Enabled();
  const proTiming = alertProTimingEnabled();
  const recapOn = weeklyRecapEnabled();
  // Round 44 (HOLLER_ACT_ON_CARD): the bid reminder line in the redesigned alert email and the recap's results line. Off: nothing below
  // reads, writes or prints anything for it (tests/r44/off-snapshots.test.ts).
  const actOn = actOnCardEnabled();
  const counts = { users_considered: 0, emailed: 0, matches_marked: 0, matches_skipped_marked: 0, skipped_throttled: 0, skipped_not_entitled: 0, skipped_alerts_off: 0, skipped_unverified: 0, skipped_no_email_provider: 0, failed: 0 };

  // Read every page BEFORE writing anything, so marking rows notified cannot shift the offsets.
  let matches: MatchRow[] = [];
  // alert_hold (migration 0027) is read with the match; before 0027 the read fails on that column and every page is read without it.
  let holdCol = 'alert_hold, ';
  for (let page = 0; page < MAX_PAGES; page++) {
    const readPage = () => admin
      .from('holler_matches')
      .select(`id, user_id, created_at, ${holdCol}${cardsV2 ? 'distance_mi, ' : ''}signal:holler_signals(id, source, external_id, expires_at, kind, title, summary, url, city, state, lat, lon, occurred_at, severity, categories, subtype:data->>subtype, approxLocation:data->>approxLocation, loc:data->>loc, alertId:data->>alertId, ${DEADLINE_SELECT}, ${VALUE_SELECT}, ${STAGE_SELECT}, ${WEATHER_SELECT}, bidBuyer:data->>buyer, ${SAM_SELECT}, ${MANAGER_SELECT})`)
      .eq('notified', false)
      .eq('status', 'new')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    let { data, error } = await readPage();
    if (error && holdCol && missingHoldColumn(error)) {
      holdCol = '';
      ({ data, error } = await readPage());
    }
    if (error) return Response.json({ error: 'query_failed', detail: error.message }, { status: 500 });
    const rows = (data ?? []) as unknown as MatchRow[];
    matches.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }

  // Round 24: every member with an un-notified match, before any filter, so the quiet-week step (off by default) never writes to them.
  const pendingUsers = new Set(matches.map((m) => m.user_id));

  // City bids are never emailed while HOLLER_BIDS_ENABLED is off, including matches stored while it was on, and a bid whose due date has
  // passed is never emailed at all (review P2-14). They are left unnotified (not stamped), so turning the flag back on resumes the open ones.
  matches = dropHiddenBids(matches, undefined, now.getTime());

  const byUser = new Map<string, MatchRow[]>();
  for (const m of matches) {
    const list = byUser.get(m.user_id) ?? [];
    list.push(m);
    byUser.set(m.user_id, list);
  }
  const userIds = [...byUser.keys()];
  counts.users_considered = userIds.length;
  // Round 24 (review P1-5): the quiet-week email, only while HOLLER_QUIET_WEEK_ENABLED is exactly "1" (lib/email/quiet-week.ts). Off,
  // this is never called and the run, its database calls and its JSON are exactly what they were before round 24.
  const emailedThisRun = new Set<string>();
  // Round 40 review P2-3: with HOLLER_WEEKLY_RECAP on, every "recap only" member is skipped by the quiet-week email (filled just before
  // it runs, below). Off: empty, and the skip set is exactly what it was.
  const recapOnlySkip = new Set<string>();
  const quietWeek = (): Promise<QuietWeekCounts> =>
    sendQuietWeek({
      db: admin,
      now,
      siteUrl,
      secret: env.CRON_SECRET!,
      emailOf: async (id) => {
        const { data, error } = await admin.auth.admin.getUserById(id);
        return error ? null : (data?.user?.email ?? null);
      },
      send: (m) => sendEmail(m),
      skip: new Set([...pendingUsers, ...emailedThisRun, ...recapOnlySkip]),
      cap: MAX_USERS_PER_RUN,
      outOfTime: () => Date.now() - started > 50_000,
    });

  // Round 40 (HOLLER_WEEKLY_RECAP): the Monday recap, after the alert emails and the quiet-week step. Off: never called.
  const weeklyRecap = (): Promise<RecapCounts> =>
    sendWeeklyRecaps({
      db: admin,
      now,
      siteUrl,
      secret: env.CRON_SECRET!,
      emailOf: async (id) => {
        const { data, error } = await admin.auth.admin.getUserById(id);
        return error ? null : (data?.user?.email ?? null);
      },
      send: (m) => sendEmail(m),
      cap: MAX_USERS_PER_RUN,
      outOfTime: () => Date.now() - started > 52_000,
      ...(actOn ? { act: true } : {}),
    });

  if (userIds.length === 0) {
    // Nothing to email, but push keeps its own record (holler_matches.pushed_at), so it still runs.
    if (recapOn) {
      if (quietWeekEnabled()) for (const id of await readAllRecapOnly(admin)) recapOnlySkip.add(id);
      const quiet = quietWeekEnabled() ? await quietWeek() : null;
      const recap = await weeklyRecap();
      const push = await pushNewMatches(admin, { now, deadline: started + 56_000 });
      return Response.json({ ok: true, ...counts, ...(quiet ? { quiet } : {}), recap, push, ms: Date.now() - started });
    }
    if (quietWeekEnabled()) {
      const quiet = await quietWeek();
      const push = await pushNewMatches(admin, { now, deadline: started + 56_000 });
      return Response.json({ ok: true, ...counts, quiet, push, ms: Date.now() - started });
    }
    const push = await pushNewMatches(admin, { now, deadline: started + 56_000 });
    return Response.json({ ok: true, ...counts, push, ms: Date.now() - started });
  }

  const profiles: ProfileRow[] = [];
  for (const ids of chunk(userIds)) {
    const read = (columns: string) => admin.from('holler_profiles').select(columns).in('user_id', ids);
    let r = await read(PROFILE_COLUMNS_0020);
    if (r.error && missingStoreColumn(r.error.message)) r = await read(PROFILE_COLUMNS);
    if (r.error) return Response.json({ error: 'profiles_failed', detail: r.error.message }, { status: 500 });
    profiles.push(...((r.data ?? []) as unknown as ProfileRow[]));
  }

  // Member language (migration 0024), read on its own so a database without the column changes nothing: the read fails, the map stays
  // empty and every member is emailed in English, exactly as before. Never throws, never blocks the run.
  const langById = new Map<string, Lang>();
  try {
    for (const ids of chunk(userIds)) {
      const { data: langRows, error: langErr } = await admin.from('holler_profiles').select('user_id, language').in('user_id', ids);
      if (langErr) break;
      for (const r of (langRows ?? []) as unknown as Array<{ user_id?: string; language?: unknown }>) {
        if (r && typeof r.user_id === 'string') langById.set(r.user_id, parseLang(r.language));
      }
    }
  } catch {
    langById.clear();
  }

  // Round 30: the member's main point, for the season line ("This week in your area", lib/season). Read only while HOLLER_SEASON_ENABLED
  // is "1", and on its own like the language: with the switch off the run makes exactly the calls it made before; a failed read only
  // leaves the season line out.
  const pointById = new Map<string, { lat: number | null; lon: number | null }>();
  if (seasonEmailEnabled()) {
    try {
      for (const ids of chunk(userIds)) {
        const { data: ptRows, error: ptErr } = await admin.from('holler_profiles').select('user_id, lat, lon').in('user_id', ids);
        if (ptErr) break;
        for (const r of (ptRows ?? []) as unknown as Array<{ user_id?: string; lat?: unknown; lon?: unknown }>) {
          if (r && typeof r.user_id === 'string') pointById.set(r.user_id, { lat: typeof r.lat === 'number' ? r.lat : null, lon: typeof r.lon === 'number' ? r.lon : null });
        }
      }
    } catch {
      pointById.clear();
    }
  }

  // Round 40: the member's area columns, for the redesigned cards (distance, area tag, keyword block), the Solo batch clock and "near
  // 78701". Read only while one of the switches is on, on its own like the language: a failed read only leaves those parts out.
  const areaById: Map<string, MemberArea> = cardsV2 || proTiming ? await readMemberAreas(admin, userIds) : new Map();

  const plan = planNotify(userIds, profiles, now);
  counts.skipped_throttled = plan.counts.throttled ?? 0;
  counts.skipped_alerts_off = plan.counts.alerts_off ?? 0;
  counts.skipped_unverified = (plan.counts.unverified ?? 0) + (plan.counts.unverified_grace ?? 0);
  counts.skipped_not_entitled = (plan.counts.not_entitled ?? 0) + (plan.counts.past_due ?? 0) + (plan.counts.missing ?? 0);

  // Ineligible users will never be emailed these matches: mark them notified so they stop crowding out paying users.
  const skipMatchIds = plan.skip.flatMap((id) => (byUser.get(id) ?? []).map((m) => m.id));
  for (const ids of chunk(skipMatchIds)) {
    const { error: sErr } = await admin.from('holler_matches').update({ notified: true }).in('id', ids);
    if (sErr) counts.failed++;
    else counts.matches_skipped_marked += ids.length;
  }

  const profileById = new Map(profiles.map((p) => [p.user_id, p]));
  let eligible = plan.send.map((id) => profileById.get(id)).filter((p): p is ProfileRow => !!p);

  // Round 40 (HOLLER_WEEKLY_RECAP): a member who chose "recap only" (holler_profiles.alert_mode, migration 0045) gets no alert email.
  // Their matches are marked notified without one (they stay in the feed and are counted in Monday's recap). Before 0045: nobody.
  const recapOnly = { members: 0, matches_marked: 0 };
  if (recapOn && eligible.length > 0) {
    const only = await readRecapOnly(admin, eligible.map((p) => p.user_id));
    if (only.size > 0) {
      const ids = eligible.filter((p) => only.has(p.user_id)).flatMap((p) => (byUser.get(p.user_id) ?? []).map((m) => m.id));
      for (const part of chunk(ids)) {
        const { error: oErr } = await admin.from('holler_matches').update({ notified: true }).in('id', part);
        if (oErr) counts.failed++;
        else recapOnly.matches_marked += part.length;
      }
      recapOnly.members = only.size;
      eligible = eligible.filter((p) => !only.has(p.user_id));
    }
  }

  // Round 40 (HOLLER_ALERT_PRO_TIMING): a Solo member's alerts wait for 7am or 4pm on the member's clock (lib/email/alert-timing.ts).
  // Their matches stay un-notified until then. Pro (paid now) is never held here.
  const batch = { deferred: 0, sent_in_window: 0 };
  if (proTiming) {
    eligible = eligible.filter((p) => {
      const tier = effectiveTier({ plan: p.plan ?? null, subscription_status: p.subscription_status, plan_source: p.plan_source ?? null, store_expires_at: p.store_expires_at ?? null }, now.getTime());
      const d = soloBatchDecision({ tier, state: areaById.get(p.user_id)?.state ?? null, lastNotifiedAt: p.last_notified_at }, now);
      if (!d.send) batch.deferred++;
      else if (tier === 'starter') batch.sent_in_window++;
      return d.send;
    });
  }

  // A resident request's filtered description is not in the public record. For the request matches of the members about to be
  // emailed, read it here with the service role by the request's public id (open requests only). A failed read only drops the text.
  const requestIds = eligible
    .slice(0, MAX_USERS_PER_RUN)
    .flatMap((p) => byUser.get(p.user_id) ?? [])
    .map((m) => (Array.isArray(m.signal) ? m.signal[0] : m.signal))
    .filter((s): s is SignalRow => !!s && s.source === HOLLER_REQUEST_SOURCE && typeof s.external_id === 'string')
    .map((s) => s.external_id as string);
  const requestText = requestIds.length > 0 ? await requestTextByPublicId(admin, requestIds, now) : new Map<string, string>();

  // Round 18 (lib/enrich/business-lookup.ts): business phone and website from public listings, for cards about to be emailed only.
  // One budget for the whole run (HOLLER_LOOKUP_MAX_PER_RUN, HOLLER_LOOKUP_MAX_PER_DAY, the DataForSEO monthly cap) and one time budget
  // (LOOKUP_RUN_BUDGET_MS, 6 s in total; each call at most 3 s; none starts after 30 s into the run). At the deadline the email goes out
  // without the lookup. Without DataForSEO credentials, without migration 0026 or with HOLLER_LOOKUP_DRY_RUN set there is no call and
  // every card is as before.
  const lookupBudget = newBudget(lookupSettings());

  for (const p of eligible.slice(0, MAX_USERS_PER_RUN)) {
    if (Date.now() - started > 50_000) break;
    try {
      const userMatches = byUser.get(p.user_id) ?? [];
      const lang: Lang = langById.get(p.user_id) ?? 'en';
      // The plan-limited trades (the ones matching uses): the opportunity label of a record depends on the trade that matched it.
      const trades = matchScope({
        categories: p.categories ?? null,
        lat: null,
        lon: null,
        state: null,
        plan: p.plan ?? null,
        subscription_status: p.subscription_status,
        plan_source: p.plan_source ?? null,
        store_expires_at: p.store_expires_at ?? null,
      }).categories;
      const labelOf = (s: SignalRow): OpportunityLabel =>
        demoteExpired(labelForMember({ ...recordLabelInput(s), categories: s.categories }, trades), deadlineOf(s), now.getTime());
      const current = userMatches
        .map((m) => ({ m, s: Array.isArray(m.signal) ? m.signal[0] : m.signal }))
        // A resident request that has ended is never mailed. Its match is left unmarked: the scan cron deletes the record and the
        // match goes with it (ON DELETE CASCADE).
        .filter((r): r is { m: MatchRow; s: SignalRow } => !!r.s && !isEndedRequest(r.s, now.getTime()));
      // Only Act Now and Coming Soon are mailed (items 0.2 and 0.3). A market_insight match is stored for the in-app feed only, and a
      // context match stored before the label rules existed is hidden: both are marked notified without an email, so neither goes out
      // nor is read again on every run.
      // A feed-only match (alert_hold, migration 0027: a permit with no business or site address, below the member's minimum, or a held
      // trade family) is not an alert: marked notified with the silent ones below, never emailed.
      const held = current.filter((r) => !!holdOf(r.m));
      const live = held.length ? current.filter((r) => !holdOf(r.m)) : current;
      const rows = live.filter((r) => isAlertLabel(labelOf(r.s)));
      // One weather alert stored once per county is one digest item (sendRows). Every duplicate match in `rows` is still marked notified below.
      const sendRows = dedupeByAlert(rows, (r) => r.s);
      const silent = live.filter((r) => !isAlertLabel(labelOf(r.s)));
      for (const part of chunk([...silent, ...held].map((r) => r.m.id))) {
        const { error: qErr } = await admin.from('holler_matches').update({ notified: true }).in('id', part);
        if (qErr) counts.failed++;
        else counts.matches_skipped_marked += part.length;
      }
      if (sendRows.length === 0) continue;

      const { data: userRes, error: uErr } = await admin.auth.admin.getUserById(p.user_id);
      const email = userRes?.user?.email;
      if (uErr || !email) {
        counts.failed++;
        continue;
      }

      // AI ranking and notes (lib/ai): stored results only, no model call. Any failure gives empty maps: newest first, no notes.
      const sigIds = sendRows.map(({ s }) => s.id).filter((x): x is number => typeof x === 'number');
      // `trades` (above) is the plan-limited list: a member who moved from Pro to Solo gets no note for a trade the plan no longer uses.
      const [aiNotes, aiScores] = await Promise.all([notesFor(admin, sigIds, trades), scoresFor(admin, sigIds, trades)]);
      // No stored AI result for any of these (or migration 0014 not applied): keep newest first, exactly as before.
      const ranked = aiScores.size === 0 ? sendRows : rankSignals(
        sendRows.map((r) => ({ id: typeof r.s.id === 'number' ? r.s.id : -1, severity: r.s.severity ?? null, occurred_at: r.s.occurred_at, r })),
        aiScores,
      ).map((x) => x.r);
      // One "Contact:" line per alert whose record names an organization. Loaded for this member's own matches only (the loader checks
      // the owner and current access, and reads at most 200 ids in one query); any failure just leaves the lines out. Read BEFORE the
      // sort because a named contact is part of the score (PLAN-2.0 item 2.7).
      const withContacts = ranked.filter(({ s }) => typeof s.id === 'number' && mayHaveContacts(s.source ?? '', s.kind));
      const contacts = await loadMemberContacts({
        db: admin,
        userId: p.user_id,
        signalIds: withContacts.map(({ s }) => s.id as number),
        places: new Map(withContacts.map(({ s }) => [s.id as number, { city: s.city, state: s.state }])),
      });
      // Act Now first, then the deterministic score, then the AI ranking or newest-first order (a stable sort), then the digest cap.
      const ordered = orderByLabelScore(
        ranked,
        (r) => labelOf(r.s),
        (r) =>
          feedScoreFor(
            { source: r.s.source ?? '', kind: r.s.kind, subtype: r.s.subtype, title: r.s.title, summary: r.s.summary, occurred_at: r.s.occurred_at, categories: r.s.categories },
            trades,
            { hasContact: typeof r.s.id === 'number' && hasNamedContact(contacts.get(r.s.id)), nowMs: now.getTime() },
          ),
      );
      // Stage updates are never cut by the cap of 10: they go first into the cut, and the digest lists them first inside their label.
      // Round 47 (HOLLER_REQUESTS_V2): a resident's request goes first, ahead of the stage updates, so the cap never cuts it. Off: as before.
      const staged = [...ordered.filter((r) => isStageUpdate(r.s)), ...ordered.filter((r) => !isStageUpdate(r.s))];
      const shown = (requestsOn ? residentFirst(staged, (r) => r.s.source) : staged).slice(0, MAX_ITEMS_IN_DIGEST);
      // The cards in this email that name a business: look up its public listing (cache first, then at most the budget's calls). Done
      // after the sort and the cap so only cards that are really sent are looked up. Any failure leaves the cards as they are.
      // No email provider means no email goes out (sendEmail skips), so nothing is looked up either.
      let cardContacts = contacts;
      if (env.RESEND_API_KEY && env.EMAIL_FROM && lookupBudget.msLeft > 0 && Date.now() - started < LOOKUP_START_CUTOFF_MS) {
        try {
          cardContacts = await lookupForCards(
            contacts,
            shown
              .filter(({ s }) => typeof s.id === 'number' && contacts.has(s.id))
              .map(({ s }) => ({ signalId: s.id as number, city: s.city, state: s.state, source: s.source ?? null, contact: namedContact({ source: s.source ?? '', kind: s.kind }, contacts.get(s.id as number)) })),
            lookupBudget,
            { db: admin, timeoutMs: LOOKUP_CALL_TIMEOUT_MS, deadline: Math.min(Date.now() + lookupBudget.msLeft, started + LOOKUP_START_CUTOFF_MS + LOOKUP_CALL_TIMEOUT_MS) },
          );
        } catch {
          cardContacts = contacts;
        }
      }
      const toItem = ({ m, s }: { m: MatchRow; s: SignalRow }): DigestItem => ({
        ...(requestsOn && s.source === HOLLER_REQUEST_SOURCE ? { residentAsk: true } : {}),
        kind: s.kind,
        // Round 23: the card's own action deep-links to this card in the feed (/app#card-<match id>, the anchor the feed renders).
        matchId: typeof m.id === 'number' ? m.id : null,
        source: s.source ?? null,
        subtype: s.subtype ?? null,
        title: s.title,
        summary: s.summary ?? null,
        // A Cobb County row's point is a stand-in for the county, so the line says so instead of naming a town.
        place: hasApproxLocation(s) ? approxLocationNote(s, lang) : [s.city, s.state].filter(Boolean).join(', ') || null,
        occurredAt: s.occurred_at,
        sourceUrl: s.url,
        detail: s.source === HOLLER_REQUEST_SOURCE && s.external_id ? (requestText.get(s.external_id) ?? null) : null,
        contact: typeof s.id === 'number' ? emailContact({ source: s.source ?? '', kind: s.kind }, cardContacts.get(s.id), lang) : null,
        note: typeof s.id === 'number' ? (aiNotes.get(s.id) ?? null) : null,
        label: labelOf(s),
        trade: tradeForRecord({ source: s.source ?? '', kind: s.kind, subtype: s.subtype, title: s.title, summary: s.summary, weather: weatherFactsOf(s) }, s.categories, trades),
        deadline: deadlineOf(s),
        jobValue: s.jobValue ?? null,
        permitStage: s.permitStage ?? null,
        permitStageAt: s.permitStageAt ?? null,
        permitStageUpdate: isStageUpdate(s),
        // Round 33: what an NWS alert names, for the alert line. Nulls while HOLLER_HAIL_ROUTING_ENABLED is off.
        ...weatherCardFields(s),
        bidLine: s.subtype === 'bid' ? bidCardLine({ buyer: s.bidBuyer, dueDate: s.dueDate, expiresAt: s.expires_at, source: s.source }, now, lang) : samCardLine({ source: s.source, summary: s.summary, setAside: s.samSetAside }, lang),
        hasSetAside: hasSetAsideLine(s.source, s.samSetAside, lang),
        // Round 35: an early notice or a planned sole source opens with its own words, not "Federal bid in" (null while the switch is off).
        ...samOpenerField(s),
        managerName: s.managerName ?? null,
        managerRole: s.managerRole ?? null,
      });
      const items: DigestItem[] = shown.map(toItem);
      const unsubscribeUrl = `${siteUrl}/api/cron/notify/unsubscribe?t=${encodeURIComponent(
        signUnsubscribeToken(p.user_id, env.CRON_SECRET!),
      )}`;
      // Round 30: "This week in your area" (lib/season), from the member's main point and plan-limited trades. Empty: no `season`.
      // Review D3: only on the member's first digest of the week (never notified, or last notified before Monday 00:00 in the metro's
      // time zone); later digests that week carry no line. Review D7: a throw here never costs the member the alert email.
      const point = pointById.get(p.user_id);
      let season: SeasonLine[] = [];
      try {
        const rows = point ? activeSeasons({ lat: point.lat, lon: point.lon, trades, date: now }) : [];
        if (rows.length > 0 && firstDigestThisWeek(p.last_notified_at, now, centreTimeZone(rows[0].centre))) season = seasonLines(rows, lang);
      } catch {
        season = [];
      }
      let remind: BidReminder[] = [];
      const mail = cardsV2
        ? await (async () => {
            // Round 40 (HOLLER_ALERT_CARDS_V2): the redesigned email (lib/email/alert-v2.ts). Built from the same ordered matches; the
            // business lookup above still ran for the first ten only. Distance, area and keyword come from the match and the member's
            // area columns; the still-open bids are one read of this member's earlier, already-notified bid matches.
            const area = areaById.get(p.user_id);
            const tier = effectiveTier({ plan: p.plan ?? null, subscription_status: p.subscription_status, plan_source: p.plan_source ?? null, store_expires_at: p.store_expires_at ?? null }, now.getTime());
            const areas = memberAreaPoints(area, tier);
            const keywords = memberKeywords(area, tier);
            const lookedUp = new Set(shown.map((r) => r.m.id));
            const v2Rows = [...shown, ...ordered.filter((r) => !lookedUp.has(r.m.id))].slice(0, V2_MAX_ITEMS);
            const v2Items: AlertV2Item[] = v2Rows.map((r) => {
              const base = toItem(r);
              return {
                ...base,
                dueDate: r.s.dueDate ?? null,
                expiresAt: r.s.expires_at ?? null,
                ...itemExtras(r.s, r.m.distance_mi, { areas, radiusMi: area?.radius_mi ?? null, tier, keywords, trade: base.trade }),
              };
            });
            const stillOpen: StillOpenBid[] = p.last_notified_at ? await readStillOpen(admin, p.user_id, now, trades) : [];
            // Round 44: "I'm on it" bids due within 3 days on the member's clock, once each (lib/act/reminders.ts). Off: no read.
            if (actOn) remind = await readBidReminders(admin, p.user_id, now, memberTimeZone(area?.state ?? null));
            return renderAlertV2({
              businessName: p.business_name,
              items: v2Items,
              totalCount: sendRows.length,
              appUrl: `${siteUrl}/app`,
              unsubscribeUrl,
              now,
              lang,
              stage: p.last_notified_at ? 'later' : 'first',
              lastAlertAt: p.last_notified_at,
              timeZone: memberTimeZone(area?.state ?? null),
              trialDay: trialDayOf(p, now, TRIAL_DAYS),
              trialDays: TRIAL_DAYS,
              homePlace: homePlaceOf(area),
              trades,
              radiusMi: area?.radius_mi ?? null,
              // A bid in the reminder box is not listed again as "still open".
              stillOpen: remind.length > 0 ? stillOpen.filter((b) => !remind.some((r) => r.matchId === b.matchId)) : stillOpen,
              batched: proTiming && tier === 'starter',
              recap: recapOn,
              ...(remind.length > 0 ? { reminders: remind } : {}),
            });
          })()
        : renderDigest({
            businessName: p.business_name,
            items,
            totalCount: sendRows.length,
            appUrl: `${siteUrl}/app`,
            unsubscribeUrl,
            now,
            lang,
            ...(season.length > 0 ? { season } : {}),
          });
      const res = await sendEmail({
        to: email,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        // RFC 8058 one-click: both headers are required for Gmail/Yahoo bulk-sender rules.
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
      if ('skipped' in res && res.skipped) {
        counts.skipped_no_email_provider++;
        continue;
      }
      if (!('ok' in res) || !res.ok) {
        counts.failed++;
        continue;
      }
      const ids = rows.map((r) => r.m.id);
      let mErr = null;
      for (const part of chunk(ids)) {
        const r = await admin.from('holler_matches').update({ notified: true }).in('id', part);
        if (r.error) mErr = r.error;
      }
      const { error: lErr } = await admin
        .from('holler_profiles')
        .update({ last_notified_at: now.toISOString() })
        .eq('user_id', p.user_id);
      if (mErr || lErr) counts.failed++;
      // Outcome log (migration 0015): stamp emailed_at on this member's alert log rows. Best effort, never throws.
      await markAlertsEmailed(admin, p.user_id, rows.map((r) => r.s.id).filter((n): n is number => typeof n === 'number'), now);
      counts.emailed++;
      emailedThisRun.add(p.user_id);
      if (remind.length > 0) await stampBidReminders(admin, p.user_id, remind, now);
      // Funnel (migration 0017): the member's first digest. `p` was read before this send, so last_notified_at is null only for
      // the first one; the unique index drops any repeat. Never throws, waits at most 1.5 s.
      if (!p.last_notified_at) await track('first_alert', { userId: p.user_id });
      counts.matches_marked += ids.length;
    } catch (e) {
      console.error('[notify] user failed', p.user_id, e instanceof Error ? e.message : e);
      counts.failed++;
    }
  }

  if (recapOn && quietWeekEnabled()) for (const id of await readAllRecapOnly(admin)) recapOnlySkip.add(id);
  const quiet = quietWeekEnabled() ? await quietWeek() : null;
  const recap = recapOn ? await weeklyRecap() : null;

  // Push (migration 0020): independent of the email above. It reads its own never-pushed matches (holler_matches.pushed_at), so a
  // member with email alerts off or an unconfirmed address still gets one, at most one per member per hour, counting only matches
  // new since the last push. Never throws; not_configured without FIREBASE_SERVICE_ACCOUNT_JSON, not_ready before migration 0020.
  const push = await pushNewMatches(admin, { now, deadline: started + 56_000 });

  // `refused` counts why answers were not attached (truncated, ambiguous, closed, address_mismatch ...); `breaker` is the owner line when the
  // daily circuit breaker stopped lookups ("Business lookups returned no usable match today (N tried). Run the lookup probe.").
  const lookup = { calls: lookupBudget.calls, found: lookupBudget.found, notFound: lookupBudget.notFound, cacheHits: lookupBudget.cacheHits, timedOut: lookupBudget.timedOut, spentUsd: lookupBudget.spentUsd, msLeft: lookupBudget.msLeft, skipped: lookupBudget.skipped, refused: lookupBudget.refused, breaker: lookupBudget.breaker };
  // Round 40: the switch blocks appear in the run's JSON only while their switch is on.
  const r40 = { ...(cardsV2 ? { cards_v2: true } : {}), ...(proTiming ? { batch } : {}), ...(recapOn ? { recap_only: recapOnly } : {}), ...(recap ? { recap } : {}) };
  return Response.json({ ok: true, ...counts, ...(quiet ? { quiet } : {}), ...r40, push, lookup, ms: Date.now() - started });
}
