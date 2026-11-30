-- Holler 0042 (round 37): the bid inbox. OWNER MUST RUN (Supabase SQL editor). Purely additive and idempotent (safe to run twice);
-- every object is prefixed holler_. Shared Supabase project: never touch non-holler objects. No extension, no function, no trigger.
--
-- One dedicated e-mail address is signed up for bid alerts from 86 local governments. Each alert that arrives (POST
-- /api/inbound/bids, switch HOLLER_BID_INBOX_ENABLED) becomes one row per bid in holler_bid_inbox: a DRAFT the owner reads at
-- /app/owner/bids/inbox and publishes with one click through the quick-add path (a normal bids-manual record). Nothing is ever published
-- automatically, and no e-mail is dropped: one that cannot be read is stored as parse_status 'unparsed' with its text.
--
-- What is stored, and what is not:
--  * from_address holds the sender's DOMAIN only ("example.gov"), never a name or an address (a check refuses an "@").
--  * raw_text is the e-mail text with e-mail addresses, phone numbers and sign-in or unsubscribe links already removed by the app, cut to
--    20,000 characters (a check refuses more). It is kept on the first row of an e-mail only.
--  * the draft columns are the fields quick add takes (title, agency, due date, link, place, number); a field that looked like contact
--    details is left empty by the app.
-- holler_bid_inbox_events holds one row per webhook failure (kind and a short note, never content): a refused signature, an oversize
-- body, a rate limit, a bad payload, a provider fetch error, a database error. The owner health e-mail counts the last day.
--
-- Service role only: RLS on with NO policies, every privilege revoked from public, anon and authenticated.
--
-- Safe to apply before or after the code: with the switch off nothing reads or writes these tables. Run it BEFORE turning the switch on.
--
-- Check (read only):
--   select parse_status, state, count(*) from public.holler_bid_inbox group by 1, 2 order by 1, 2;
--   select kind, count(*) from public.holler_bid_inbox_events where at > now() - interval '1 day' group by 1;
-- Rollback (loses the stored e-mails): drop table public.holler_bid_inbox; drop table public.holler_bid_inbox_events;

create table if not exists public.holler_bid_inbox (
  id bigserial primary key,
  received_at timestamptz not null default now(),
  -- One e-mail: the provider's message id ("r:<resend id>") or a hash. item_index numbers the bids found in it, from 0.
  email_key text not null,
  item_index int not null default 0,
  from_address text,
  subject text,
  raw_text text,
  -- Which alert source (lib/signals/bid-inbox/sources.ts) sent it, matched by links, sender domain and name. Null: unmatched.
  matched_source text,
  matched_government text,
  match_status text not null default 'unmatched',
  family text,
  -- parsed = ready; partial = needs check or edit (the reason is in error); unparsed = nothing readable; duplicate = same bid link as an
  -- earlier e-mail; rejected = a rule refuses it (terms host, outside the area, wrong address); info = an award, cancellation or result
  -- notice; rejected_by_db = the database refused the rows read from the e-mail, so only its text is kept.
  parse_status text not null,
  -- The e-mail's own SPF / DKIM / DMARC result as the receiving server reported it: pass, fail, or unknown (not available). Only "pass"
  -- (with the e-mail tied to one government and the link on its own host) makes a draft ready.
  auth_result text not null default 'unknown',
  -- The owner's decision on a draft: new (waiting), published (a bid record was made), dismissed.
  state text not null default 'new',
  draft_title text,
  draft_agency text,
  draft_due text,
  draft_url text,
  draft_place text,
  draft_solicitation text,
  -- The bid's identity (its link, plus the title when the link does not carry the bid's own id). A second e-mail for it is 'duplicate'.
  dedupe_key text,
  duplicate_of bigint,
  published_record_id bigint,
  error text,
  constraint holler_bid_inbox_parse_status_check check (parse_status in ('parsed', 'partial', 'unparsed', 'duplicate', 'rejected', 'info', 'rejected_by_db')),
  constraint holler_bid_inbox_auth_result_check check (auth_result in ('pass', 'fail', 'unknown')),
  constraint holler_bid_inbox_state_check check (state in ('new', 'published', 'dismissed')),
  constraint holler_bid_inbox_match_status_check check (match_status in ('matched', 'ambiguous', 'unmatched')),
  constraint holler_bid_inbox_from_domain_only check (from_address is null or (from_address !~ '[@<> ]' and char_length(from_address) <= 255)),
  constraint holler_bid_inbox_raw_len check (raw_text is null or char_length(raw_text) <= 20100),
  constraint holler_bid_inbox_subject_len check (subject is null or char_length(subject) <= 320),
  constraint holler_bid_inbox_error_len check (error is null or char_length(error) <= 1200),
  constraint holler_bid_inbox_draft_len check (
    coalesce(char_length(draft_title), 0) <= 300 and coalesce(char_length(draft_agency), 0) <= 200 and coalesce(char_length(draft_due), 0) <= 40
    and coalesce(char_length(draft_url), 0) <= 600 and coalesce(char_length(draft_place), 0) <= 80 and coalesce(char_length(draft_solicitation), 0) <= 80
  ),
  constraint holler_bid_inbox_email_item_key unique (email_key, item_index)
);

-- A bid's link appears once among the rows that are not duplicates; the second e-mail for it is stored as 'duplicate' (the app checks first,
-- this index settles two e-mails arriving at the same moment).
create unique index if not exists holler_bid_inbox_dedupe_idx
  on public.holler_bid_inbox (dedupe_key)
  where dedupe_key is not null and parse_status <> 'duplicate';

create index if not exists holler_bid_inbox_received_idx on public.holler_bid_inbox (received_at desc);
create index if not exists holler_bid_inbox_source_idx on public.holler_bid_inbox (matched_source, received_at desc);
create index if not exists holler_bid_inbox_waiting_idx on public.holler_bid_inbox (state, parse_status);

alter table public.holler_bid_inbox enable row level security;
revoke all on table public.holler_bid_inbox from public, anon, authenticated;
revoke all on sequence public.holler_bid_inbox_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_bid_inbox to service_role;
grant usage, select on sequence public.holler_bid_inbox_id_seq to service_role;

comment on table public.holler_bid_inbox is
  'Bid alert e-mails (sender domain only, contact details removed) and the draft bids read from them. Service role only. Round 37.';

create table if not exists public.holler_bid_inbox_events (
  id bigserial primary key,
  at timestamptz not null default now(),
  kind text not null,
  detail text,
  constraint holler_bid_inbox_events_kind_check check (kind in ('bad_signature', 'too_big', 'rate_limited', 'bad_json', 'fetch_failed', 'db_failed', 'not_configured', 'bad_event')),
  constraint holler_bid_inbox_events_detail_len check (detail is null or char_length(detail) <= 200)
);

create index if not exists holler_bid_inbox_events_at_idx on public.holler_bid_inbox_events (at desc);

alter table public.holler_bid_inbox_events enable row level security;
revoke all on table public.holler_bid_inbox_events from public, anon, authenticated;
revoke all on sequence public.holler_bid_inbox_events_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_bid_inbox_events to service_role;
grant usage, select on sequence public.holler_bid_inbox_events_id_seq to service_role;

comment on table public.holler_bid_inbox_events is
  'One row per bid inbox webhook failure (kind and a short note, never content). Service role only. Round 37.';
