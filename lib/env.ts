export const ENV_KEYS = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SITE_URL',
  'CRON_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'AI_GATEWAY_API_KEY',
  'AI_CLASSIFY_MODEL',
  'AI_MONTHLY_CAP_USD',
  'AI_MAX_SIGNALS_PER_RUN',
  'AI_MAX_SIGNALS_PER_DAY',
  'BRAVE_SEARCH_API_KEY',
  'SERPER_API_KEY',
  'SAM_API_KEY',
  'TICKETMASTER_API_KEY',
  'SOCRATA_APP_TOKEN',
  'SUPPORT_EMAIL',
  'ADMIN_EMAIL',
  'BLUESKY_HANDLE',
  'BLUESKY_APP_PASSWORD',
  'INDEXNOW_KEY',
  'REQUESTS_ENABLED',
  'HOLLER_BIDS_ENABLED',
  'HOLLER_LOCAL_BIDS_ENABLED',
  'HOLLER_PAGE_WATCH_ENABLED',
  'HOLLER_PROBATION_FETCH',
  'HOLLER_STAGE_UPDATES_ENABLED',
  'HOLLER_VIOLATION_OWNERS_ENABLED',
  'HOLLER_BUILDERS_PANEL_ENABLED',
  'HOLLER_LICENSE_SYNC_ENABLED',
  'FIRECRAWL_API_KEY',
  'FIRECRAWL_RUN_CREDIT_CAP',
  'FIRECRAWL_DAILY_CREDIT_CAP',
  'FIRECRAWL_MONTHLY_CREDIT_CAP',
  'FIRECRAWL_MIN_REMAINING',
  'FIRECRAWL_PROBE_DAILY_CAP',
  'REVENUECAT_WEBHOOK_SECRET',
  'REVENUECAT_ALLOW_SANDBOX',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'DATAFORSEO_LOGIN',
  'DATAFORSEO_PASSWORD',
  'DATAFORSEO_MONTHLY_CAP_USD',
  'HOLLER_KEYWORD_VOLUME_ENABLED',
  'HOLLER_LOOKUP_MAX_PER_RUN',
  'HOLLER_LOOKUP_MAX_PER_DAY',
  'HOLLER_LOOKUP_DRY_RUN',
  'HOLLER_PREVIEW_FIXTURES',
  'HOLLER_QUIET_WEEK_ENABLED',
  'HOLLER_SEASON_ENABLED',
  'HOLLER_SEASON_R35_ENABLED',
  'HOLLER_SAM_BACKFILL_ENABLED',
  'HOLLER_SAM_LABELS_ENABLED',
  'HOLLER_STRIPE_BRANDING_ENABLED',
  'HOLLER_BUSINESS_TAG_FIX_ENABLED',
  'HOLLER_ERATE_ENABLED',
  'HOLLER_HAIL_ROUTING_ENABLED',
  'HOLLER_LSR_ENABLED',
  'HOLLER_MANUAL_BIDS_ENABLED',
  'HOLLER_OWNER_USER_ID',
  'HOLLER_ROAD_WORDS_ENABLED',
  'HOLLER_STALE_SOURCE_RULE_ENABLED',
  'HOLLER_FOLLOWUP_FILTER_ENABLED',
  'HOLLER_PW_RULES_ENABLED',
  'HOLLER_USASPENDING_WINDOW_ENABLED',
  'HOLLER_GWINNETT_LONG_TIMEOUT_ENABLED',
  'HOLLER_BID_INBOX_ENABLED',
  'HOLLER_BID_INBOX_ADDRESS',
  'HOLLER_BID_INBOX_WEBHOOK_SECRET',
  'HOLLER_BID_INBOX_SIGNUP_DATE',
  'HOLLER_BID_INBOX_RESEND_KEY',
  'HOLLER_CHECK_LOG_ENABLED',
  'HOLLER_ALERT_CARDS_V2',
  'HOLLER_ALERT_PRO_TIMING',
  'HOLLER_WEEKLY_RECAP',
  'HOLLER_PROBATION_HEALTH_SPLIT_ENABLED',
  'HOLLER_PHL_311_ENABLED',
  'HOLLER_CARTO_COVERAGE_ENABLED',
  'HOLLER_COVERAGE_MAP_ENABLED',
  'HOLLER_ACT_ON_CARD',
  'HOLLER_NYC_HEAT_LIVE',
  'HOLLER_DC_311_LIVE',
  'HOLLER_ARLINGTONVA_PERMITS_ENABLED',
  'HOLLER_REQUESTS_V2',
  'HOLLER_REQUEST_ROUTING',
  'HOLLER_REQUEST_INVITES',
  'HOLLER_OPTOUT_SECRET',
  'HOLLER_RETIRED_FEEDS_ENABLED',
  // Round 48 (lib/signals/r48-switches.ts): one default-off switch per new launch-market source, all on probation.
  'HOLLER_NYC_FACADES_ENABLED',
  'HOLLER_NYC_BOILERS_ENABLED',
  'HOLLER_NYC_ELEVATORS_ENABLED',
  'HOLLER_NYS_SLA_PENDING_ENABLED',
  'HOLLER_PG_MOMENTUM_ENABLED',
  'HOLLER_ARLINGTONVA_STOPWORK_ENABLED',
  'HOLLER_ARLINGTONVA_SALES_ENABLED',
  'HOLLER_DC_SALES_ENABLED',
  'HOLLER_CHICAGO_CONTRACTS_ENABLED',
  'HOLLER_NYC_CONTRACTS_ENABLED',
  'HOLLER_FAIRFAX_UPLOAD_ENABLED',
] as const;

export type EnvKey = (typeof ENV_KEYS)[number];

// NEXT_PUBLIC_* must be referenced literally so Next can inline them in client bundles.
export const env: Record<EnvKey, string | undefined> = {
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  CRON_SECRET: process.env.CRON_SECRET,
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  // Vercel stores this key as `resend_api_key_holler` (sensitive keys cannot be renamed); either name works.
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? process.env.resend_api_key_holler,
  EMAIL_FROM: process.env.EMAIL_FROM,
  AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
  // Read again from process.env inside lib/ai (classifyModelId, monthlyCapUsd); listed here so .env.example and LAUNCH.md name them.
  AI_CLASSIFY_MODEL: process.env.AI_CLASSIFY_MODEL,
  AI_MONTHLY_CAP_USD: process.env.AI_MONTHLY_CAP_USD,
  AI_MAX_SIGNALS_PER_RUN: process.env.AI_MAX_SIGNALS_PER_RUN,
  AI_MAX_SIGNALS_PER_DAY: process.env.AI_MAX_SIGNALS_PER_DAY,
  BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY,
  SERPER_API_KEY: process.env.SERPER_API_KEY,
  SAM_API_KEY: process.env.SAM_API_KEY,
  TICKETMASTER_API_KEY: process.env.TICKETMASTER_API_KEY,
  SOCRATA_APP_TOKEN: process.env.SOCRATA_APP_TOKEN,
  SUPPORT_EMAIL: process.env.SUPPORT_EMAIL,
  ADMIN_EMAIL: process.env.ADMIN_EMAIL,
  BLUESKY_HANDLE: process.env.BLUESKY_HANDLE,
  BLUESKY_APP_PASSWORD: process.env.BLUESKY_APP_PASSWORD,
  INDEXNOW_KEY: process.env.INDEXNOW_KEY,
  REQUESTS_ENABLED: process.env.REQUESTS_ENABLED,
  HOLLER_BIDS_ENABLED: process.env.HOLLER_BIDS_ENABLED,
  HOLLER_LOCAL_BIDS_ENABLED: process.env.HOLLER_LOCAL_BIDS_ENABLED,
  /** Round 20 page watch: the master switch (default off). Nothing is requested from any bid page while it is off. */
  HOLLER_PAGE_WATCH_ENABLED: process.env.HOLLER_PAGE_WATCH_ENABLED,
  /** Round 21: every probation request (default ON; "0" stops them all; lib/signals/probation-fetch.ts reads it at call time). */
  HOLLER_PROBATION_FETCH: process.env.HOLLER_PROBATION_FETCH,
  HOLLER_STAGE_UPDATES_ENABLED: process.env.HOLLER_STAGE_UPDATES_ENABLED,
  // Round 18: owner companies on code-violation cards; read at call time in lib/contacts/owner-switch.ts. Off unless 1, true, on or yes.
  HOLLER_VIOLATION_OWNERS_ENABLED: process.env.HOLLER_VIOLATION_OWNERS_ENABLED,
  // Round 19 integration: "Who's building near you" on /app; read at call time in lib/builders/switch.ts. Off unless 1, true, on or yes.
  HOLLER_BUILDERS_PANEL_ENABLED: process.env.HOLLER_BUILDERS_PANEL_ENABLED,
  // Round 20 licence files (lib/licenses/switch.ts reads it again from process.env).
  HOLLER_LICENSE_SYNC_ENABLED: process.env.HOLLER_LICENSE_SYNC_ENABLED,
  FIRECRAWL_API_KEY: process.env.FIRECRAWL_API_KEY,
  FIRECRAWL_RUN_CREDIT_CAP: process.env.FIRECRAWL_RUN_CREDIT_CAP,
  FIRECRAWL_DAILY_CREDIT_CAP: process.env.FIRECRAWL_DAILY_CREDIT_CAP,
  FIRECRAWL_MONTHLY_CREDIT_CAP: process.env.FIRECRAWL_MONTHLY_CREDIT_CAP,
  FIRECRAWL_MIN_REMAINING: process.env.FIRECRAWL_MIN_REMAINING,
  FIRECRAWL_PROBE_DAILY_CAP: process.env.FIRECRAWL_PROBE_DAILY_CAP,
  REVENUECAT_WEBHOOK_SECRET: process.env.REVENUECAT_WEBHOOK_SECRET,
  REVENUECAT_ALLOW_SANDBOX: process.env.REVENUECAT_ALLOW_SANDBOX,
  FIREBASE_SERVICE_ACCOUNT_JSON: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
  // Read again from process.env in lib/dataforseo/client.ts and app/api/cron/dataforseo; listed here so .env.example and LAUNCH.md name them.
  DATAFORSEO_LOGIN: process.env.DATAFORSEO_LOGIN,
  DATAFORSEO_PASSWORD: process.env.DATAFORSEO_PASSWORD,
  DATAFORSEO_MONTHLY_CAP_USD: process.env.DATAFORSEO_MONTHLY_CAP_USD,
  // Round 35: the monthly DataForSEO job (keyword volume, location mode, AI mention check) spends nothing unless this is 1, true, on or yes. Server only; read at call time in lib/dataforseo/switch.ts.
  HOLLER_KEYWORD_VOLUME_ENABLED: process.env.HOLLER_KEYWORD_VOLUME_ENABLED,
  // Round 18 business listing lookup (lib/enrich/business-lookup.ts lookupSettings reads them again from process.env).
  HOLLER_LOOKUP_MAX_PER_RUN: process.env.HOLLER_LOOKUP_MAX_PER_RUN,
  HOLLER_LOOKUP_MAX_PER_DAY: process.env.HOLLER_LOOKUP_MAX_PER_DAY,
  HOLLER_LOOKUP_DRY_RUN: process.env.HOLLER_LOOKUP_DRY_RUN,
  // Local only (lib/seo/home-live.ts previewFixturesEnabled): ignored whenever VERCEL is set.
  HOLLER_PREVIEW_FIXTURES: process.env.HOLLER_PREVIEW_FIXTURES,
  // Round 24: the quiet-week email (lib/email/quiet-week.ts). Read again at call time there; listed here so .env.example and LAUNCH.md name it.
  HOLLER_QUIET_WEEK_ENABLED: process.env.HOLLER_QUIET_WEEK_ENABLED,
  // Round 30: the season line in the alert and quiet-week emails (lib/season/active.ts seasonEmailEnabled). Read again at call time there.
  HOLLER_SEASON_ENABLED: process.env.HOLLER_SEASON_ENABLED,
  // Round 35: the second batch of season rows (lib/season/table-r35.ts, read through lib/season/active.ts seasonTable). Read again at call time there; server code only. Off unless 1, true, on or yes.
  HOLLER_SEASON_R35_ENABLED: process.env.HOLLER_SEASON_R35_ENABLED,
  // Round 33: the one-off SAM.gov backfill (scripts/sam-backfill.ts, lib/signals/sam-backfill.ts). Read at call time there; no cron or page reads it.
  HOLLER_SAM_BACKFILL_ENABLED: process.env.HOLLER_SAM_BACKFILL_ENABLED,
  // Round 33 review: the SAM.gov notice labels (lib/signals/sam-labels-switch.ts). Off unless 1, true, on or yes. Round 34: inlined at build (lib/build-switches.ts).
  HOLLER_SAM_LABELS_ENABLED: process.env.HOLLER_SAM_LABELS_ENABLED,
  HOLLER_STRIPE_BRANDING_ENABLED: process.env.HOLLER_STRIPE_BRANDING_ENABLED,
  // Round 33: new-business licences tagged by their own type, and rows outside the source's area dropped (lib/signals/mapping/business.ts). Round 34: inlined at build (lib/build-switches.ts).
  HOLLER_BUSINESS_TAG_FIX_ENABLED: process.env.HOLLER_BUSINESS_TAG_FIX_ENABLED,
  // Round 33: E-Rate school and library network bids (lib/signals/adapters/erate.ts); read at call time in lib/signals/bid-sources.ts. Off unless 1, true, on or yes.
  HOLLER_ERATE_ENABLED: process.env.HOLLER_ERATE_ENABLED,
  // Round 33: hail size and gust routing plus the alert line on weather cards (lib/signals/weather-hazard.ts hailRoutingEnabled). Read again at call time there.
  HOLLER_HAIL_ROUTING_ENABLED: process.env.HOLLER_HAIL_ROUTING_ENABLED,
  // Round 33: NWS local storm reports from the Iowa Environmental Mesonet (lib/signals/adapters/lsr.ts lsrEnabled). Read again at call time there.
  HOLLER_LSR_ENABLED: process.env.HOLLER_LSR_ENABLED,
  // Round 33: the owner's hand-added bid pages (/app/owner/bids, lib/signals/manual-bids/flag.ts reads it again at call time).
  HOLLER_MANUAL_BIDS_ENABLED: process.env.HOLLER_MANUAL_BIDS_ENABLED,
  // Round 33 review P1-1: the Supabase user id (UUID) of the owner's own account; the only account that can open /app/owner/bids. Read
  // at call time in lib/signals/manual-bids/owner-id.ts. Empty or not a UUID: nobody.
  HOLLER_OWNER_USER_ID: process.env.HOLLER_OWNER_USER_ID,
  // Round 34: more road words (freeway, lanes, ramp, Blvd, St, Rd, Ave, I-5 ...) in the wind damage rule and the LSR adapter (lib/signals/carry.ts roadWordsEnabled). Read again at call time there. Round 34: inlined at build (lib/build-switches.ts).
  HOLLER_ROAD_WORDS_ENABLED: process.env.HOLLER_ROAD_WORDS_ENABLED,
  HOLLER_STALE_SOURCE_RULE_ENABLED: process.env.HOLLER_STALE_SOURCE_RULE_ENABLED,
  // Round 35: follow-up emails (lifecycle welcome, trial-ending, trial-ended; the outcome follow-up) apply the feed's bid switches, the owner's bid retirement and the alert hold (lib/signals/followup-filter.ts). Read at call time there. Off unless 1, true, on or yes.
  HOLLER_FOLLOWUP_FILTER_ENABLED: process.env.HOLLER_FOLLOWUP_FILTER_ENABLED,
  // Round 35: the pressure-washing rule set for a member with House cleaning AND Siding and gutters (lib/signals/lead-rules.ts pwRuleOf). Inlined at build (lib/build-switches.ts).
  HOLLER_PW_RULES_ENABLED: process.env.HOLLER_PW_RULES_ENABLED,
  // Round 37: the USAspending request always covers at least the last 3 days of last_modified_date (lib/signals/usaspending-switch.ts). Server only; read at call time there. Off unless 1, true, on or yes.
  HOLLER_USASPENDING_WINDOW_ENABLED: process.env.HOLLER_USASPENDING_WINDOW_ENABLED,
  // Round 37: the daily bids-gwinnett run after a timed-out extraction waits up to 34 s (lib/firecrawl/gwinnett-switch.ts). Server only; read at call time there. Off unless 1, true, on or yes.
  HOLLER_GWINNETT_LONG_TIMEOUT_ENABLED: process.env.HOLLER_GWINNETT_LONG_TIMEOUT_ENABLED,
  // Round 37: the bid inbox (lib/signals/bid-inbox). The four below are read again from process.env at call time there (flag.ts, deps.ts); server code only.
  // The switch: off unless 1, true, on or yes. Off: POST /api/inbound/bids and /app/owner/bids/inbox answer 404 and nothing is stored.
  HOLLER_BID_INBOX_ENABLED: process.env.HOLLER_BID_INBOX_ENABLED,
  // The address the alerts are sent to (planned: bids@in.localholler.com, a subdomain, so the main domain's mail is untouched).
  HOLLER_BID_INBOX_ADDRESS: process.env.HOLLER_BID_INBOX_ADDRESS,
  // The signing secret of the inbound webhook (Resend's whsec_... secret, or the secret a forwarder signs with). A secret: never logged.
  HOLLER_BID_INBOX_WEBHOOK_SECRET: process.env.HOLLER_BID_INBOX_WEBHOOK_SECRET,
  // Optional YYYY-MM-DD: the day the alert sign-ups were made; starts the 21 day quiet clock for a source that has never sent anything.
  HOLLER_BID_INBOX_SIGNUP_DATE: process.env.HOLLER_BID_INBOX_SIGNUP_DATE,
  // A Resend key with full access, used only to read received bid alert e-mails (lib/signals/bid-inbox/deps.ts). Sending keeps its own sending-only key. A secret: never logged.
  HOLLER_BID_INBOX_RESEND_KEY: process.env.HOLLER_BID_INBOX_RESEND_KEY,
  // Round 38: log every /check answer (time, trade, ZIP, cell, verdict; no IP, user agent, email or name; the time is rounded to the hour) for the owner's demand view (lib/check/log.ts). Server only; read at call time. Off unless 1, true, on or yes.
  HOLLER_CHECK_LOG_ENABLED: process.env.HOLLER_CHECK_LOG_ENABLED,
  // Round 40: the alert email switches (lib/email/alert-switches.ts). Each is off unless 1, true, on or yes. Server only; read at call time
  // by the notify cron and app/api/alerts/recap. HOLLER_ALERT_CARDS_V2: the redesigned alert email. HOLLER_ALERT_PRO_TIMING: Solo alerts
  // batched at 7am and 4pm local. HOLLER_WEEKLY_RECAP: the Monday recap and the "recap only" preference (needs migration 0045).
  HOLLER_ALERT_CARDS_V2: process.env.HOLLER_ALERT_CARDS_V2,
  HOLLER_ALERT_PRO_TIMING: process.env.HOLLER_ALERT_PRO_TIMING,
  HOLLER_WEEKLY_RECAP: process.env.HOLLER_WEEKLY_RECAP,
  // Round 41 (lib/signals/probation-health.ts): the health email names the probation sources and says their "new" rows are samples. Server only.
  HOLLER_PROBATION_HEALTH_SPLIT_ENABLED: process.env.HOLLER_PROBATION_HEALTH_SPLIT_ENABLED,
  // Round 41 (lib/signals/adapters/carto-datasets.ts): fetch the Philadelphia 311 probation feed (carto-phl-311). Server only.
  HOLLER_PHL_311_ENABLED: process.env.HOLLER_PHL_311_ENABLED,
  // Round 41 (lib/signals/carto-coverage-switch.ts): count the live Philadelphia Carto feeds as local coverage. Inlined at build.
  HOLLER_CARTO_COVERAGE_ENABLED: process.env.HOLLER_CARTO_COVERAGE_ENABLED,
  // Round 43 (lib/coverage/switch.ts): the /coverage map, its Spanish twin and the links to them. Server only; read at render.
  HOLLER_COVERAGE_MAP_ENABLED: process.env.HOLLER_COVERAGE_MAP_ENABLED,
  // Round 44 (lib/act/switch.ts): acting on a card (I'm on it / Not for me / Done, one next step per card, the outcome question, the bid
  // reminder line, the On it follow-up email and the recap results line). Server only; the feed gets the answer as a prop. Needs 0046.
  HOLLER_ACT_ON_CARD: process.env.HOLLER_ACT_ON_CARD,
  // Round 45 (lib/signals/launch-switches.ts): NYC HPD heat and hot water orders live (socrata-nyc-hpd-heat; HVAC and plumbing only, one
  // heads-up per building per heating season). Server only; read when the dataset configs load, so a change takes effect with a redeploy.
  HOLLER_NYC_HEAT_LIVE: process.env.HOLLER_NYC_HEAT_LIVE,
  // Round 45: DC 311 (arcgis-dc-311) leaves probation and stores its rows. Server only; read when the dataset configs load (redeploy).
  HOLLER_DC_311_LIVE: process.env.HOLLER_DC_311_LIVE,
  // Round 45: fetch the Arlington County VA permit feed (odata-arlingtonva-permits) ON PROBATION. Server only; read at call time.
  HOLLER_ARLINGTONVA_PERMITS_ENABLED: process.env.HOLLER_ARLINGTONVA_PERMITS_ENABLED,
  // Round 47 (lib/requests/v2-switch.ts): the request portal v2. Each off unless 1, true, on or yes. Server only; read at call time (the
  // prerendered pages at the next deployment). All three need migration 0047 first. HOLLER_REQUESTS_V2: the honest count on the form, the
  // resident status page, /es/request, the entry blocks, the resident card first for members. HOLLER_REQUEST_ROUTING: unmatched requests go
  // to the owner queue at /app/owner/requests (owner = HOLLER_OWNER_USER_ID). HOLLER_REQUEST_INVITES: the owner may invite one business by
  // email from that queue (needs HOLLER_REQUEST_ROUTING on too).
  HOLLER_REQUESTS_V2: process.env.HOLLER_REQUESTS_V2,
  HOLLER_REQUEST_ROUTING: process.env.HOLLER_REQUEST_ROUTING,
  HOLLER_REQUEST_INVITES: process.env.HOLLER_REQUEST_INVITES,
  // Round 47 review D1-P2-3: the key of the invite and opt-out address hashes (lib/requests/owner.ts inviteEmailHash). A secret: never
  // logged. Used for nothing else. NEVER rotate it: a new key makes every stored opt-out stop matching. Invites refuse to send without it.
  HOLLER_OPTOUT_SECRET: process.env.HOLLER_OPTOUT_SECRET,
  // Round 46 (lib/signals/retired-sources.ts): skip the probation feeds whose upstream is gone and give quiet feeds their recorded reason
  // in the health email. Server only; read at call time.
  HOLLER_RETIRED_FEEDS_ENABLED: process.env.HOLLER_RETIRED_FEEDS_ENABLED,
  // Round 48 (lib/signals/r48-switches.ts): fetch one new launch-market source each, ON PROBATION (samples only). Off unless 1, true, on or
  // yes. Server only; read at call time. HOLLER_FAIRFAX_UPLOAD_ENABLED also opens the owner page /app/owner/fairfax.
  HOLLER_NYC_FACADES_ENABLED: process.env.HOLLER_NYC_FACADES_ENABLED,
  HOLLER_NYC_BOILERS_ENABLED: process.env.HOLLER_NYC_BOILERS_ENABLED,
  HOLLER_NYC_ELEVATORS_ENABLED: process.env.HOLLER_NYC_ELEVATORS_ENABLED,
  HOLLER_NYS_SLA_PENDING_ENABLED: process.env.HOLLER_NYS_SLA_PENDING_ENABLED,
  HOLLER_PG_MOMENTUM_ENABLED: process.env.HOLLER_PG_MOMENTUM_ENABLED,
  HOLLER_ARLINGTONVA_STOPWORK_ENABLED: process.env.HOLLER_ARLINGTONVA_STOPWORK_ENABLED,
  HOLLER_ARLINGTONVA_SALES_ENABLED: process.env.HOLLER_ARLINGTONVA_SALES_ENABLED,
  HOLLER_DC_SALES_ENABLED: process.env.HOLLER_DC_SALES_ENABLED,
  HOLLER_CHICAGO_CONTRACTS_ENABLED: process.env.HOLLER_CHICAGO_CONTRACTS_ENABLED,
  HOLLER_NYC_CONTRACTS_ENABLED: process.env.HOLLER_NYC_CONTRACTS_ENABLED,
  HOLLER_FAIRFAX_UPLOAD_ENABLED: process.env.HOLLER_FAIRFAX_UPLOAD_ENABLED,
};

export function hasEnv(...k: EnvKey[]): boolean {
  return k.every((key) => typeof env[key] === 'string' && env[key]!.length > 0);
}

export const siteUrl = (env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
