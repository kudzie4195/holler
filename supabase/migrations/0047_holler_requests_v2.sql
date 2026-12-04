-- Holler round 47: request portal v2 (HOLLER_REQUESTS_V2, HOLLER_REQUEST_ROUTING, HOLLER_REQUEST_INVITES). OWNER RUNS THIS BY HAND.
-- Purely additive and idempotent (safe to run twice); every object is prefixed holler_. Shared Supabase project: nothing else is touched.
-- With all three switches off the app never reads or writes anything below, so the code works before and after this runs.
--
-- 1. holler_requests gets:
--    status_token_hash  sha256 of the resident status-page token (domain prefix 'holler-request:status:'), unique, like close_token_hash.
--    lang               'en' or 'es': the language the resident used, for the emails and pages Holler sends them.
--    matched_members    how many members the request was matched to when it went live (a count, no names).
--    route_state        null, or the owner queue state: 'queued' (matched nobody), 'handled', 'closing' (the owner's "close as no
--                       match" claimed it; the email goes out once), 'no_match' (closed as no match, or ran out with no reply).
--    routed_at, route_done_at, route_note (the owner's own note, at most 500 characters).
--    route_notified_at  when a routed request that ran out was settled: its "ran out without a reply" email was sent (then it is
--                       closed and wiped), or it had a reply and needs none.
--    route_notify_attempts  sends tried for that email (at most 2: one retry on the next cron run, then the address is wiped on schedule).
-- 2. holler_request_invites: one row per business the owner invited to one request. No email address is stored, only a sha256 of it
--    (so the same address is never emailed twice for one request), the business name and place the owner typed, the language, and the
--    sha256 hashes of the single-use reply token and the opt-out token. replied_at is set when the business used its one reply.
--    The address hash is keyed (HMAC-SHA256 with HOLLER_OPTOUT_SECRET, a secret used for nothing else and never rotated), so reading
--    the table does not confirm a guessed address. The rows
--    are deleted by the request housekeeping once their request has ended and been wiped.
-- 3. holler_request_optouts: the same keyed hash of every invited address that asked never to be emailed again. Checked before every
--    invite. Kept for good.
-- 4. The 0005 reply guard now counts invite replies too, and a new guard on holler_request_invites applies the same rule (request open
--    and unexpired, at most 5 replies in all) when an invite reply is recorded. Both lock the parent request row (FOR UPDATE), so a member
--    reply and an invite reply at the same moment cannot make a sixth.
-- Both new tables are service-role only: RLS on with NO policies, every privilege revoked from anon and authenticated.

-- ---------------------------------------------------------------------------
-- 1. holler_requests
-- ---------------------------------------------------------------------------
alter table public.holler_requests add column if not exists status_token_hash text;
alter table public.holler_requests add column if not exists lang text;
alter table public.holler_requests add column if not exists matched_members integer;
alter table public.holler_requests add column if not exists route_state text;
alter table public.holler_requests add column if not exists routed_at timestamptz;
alter table public.holler_requests add column if not exists route_done_at timestamptz;
alter table public.holler_requests add column if not exists route_note text;
alter table public.holler_requests add column if not exists route_notified_at timestamptz;
alter table public.holler_requests add column if not exists route_notify_attempts smallint not null default 0;

create unique index if not exists holler_requests_status_token_key on public.holler_requests (status_token_hash) where status_token_hash is not null;
create index if not exists holler_requests_route_idx on public.holler_requests (route_state, routed_at);
create index if not exists holler_requests_route_expiry_idx on public.holler_requests (route_state, expires_at) where route_notified_at is null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_lang_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_lang_check check (lang is null or lang in ('en', 'es'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_route_state_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests
      add constraint holler_requests_route_state_check check (route_state is null or route_state in ('queued', 'handled', 'closing', 'no_match'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_route_note_len' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_route_note_len check (route_note is null or char_length(route_note) <= 500);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_matched_members_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_matched_members_check check (matched_members is null or matched_members >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_notify_attempts_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_notify_attempts_check check (route_notify_attempts between 0 and 2);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. holler_request_invites
-- ---------------------------------------------------------------------------
create table if not exists public.holler_request_invites (
  id bigserial primary key,
  request_id uuid not null references public.holler_requests(id) on delete cascade,
  email_hash text not null,
  business_name text not null,
  business_place text,
  lang text not null default 'en',
  reply_token_hash text not null,
  optout_token_hash text not null,
  created_at timestamptz not null default now(),
  replied_at timestamptz,
  constraint holler_request_invites_request_email_key unique (request_id, email_hash),
  constraint holler_request_invites_reply_token_key unique (reply_token_hash),
  constraint holler_request_invites_optout_token_key unique (optout_token_hash),
  constraint holler_request_invites_lang_check check (lang in ('en', 'es')),
  constraint holler_request_invites_name_len check (char_length(business_name) between 1 and 80),
  constraint holler_request_invites_place_len check (business_place is null or char_length(business_place) <= 80),
  constraint holler_request_invites_hash_shape check (email_hash ~ '^[0-9a-f]{64}$')
);

-- The daily cap counts the rows of the last 24 hours; the reply caps count by request.
create index if not exists holler_request_invites_created_idx on public.holler_request_invites (created_at desc);
create index if not exists holler_request_invites_request_idx on public.holler_request_invites (request_id);

alter table public.holler_request_invites enable row level security;
revoke all on table public.holler_request_invites from public, anon, authenticated;
revoke all on sequence public.holler_request_invites_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_request_invites to service_role;
grant usage, select on sequence public.holler_request_invites_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- 3. holler_request_optouts
-- ---------------------------------------------------------------------------
create table if not exists public.holler_request_optouts (
  email_hash text primary key,
  created_at timestamptz not null default now(),
  constraint holler_request_optouts_hash_shape check (email_hash ~ '^[0-9a-f]{64}$')
);

alter table public.holler_request_optouts enable row level security;
revoke all on table public.holler_request_optouts from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_request_optouts to service_role;

-- ---------------------------------------------------------------------------
-- 4. One cap for both kinds of reply (5 per request), enforced in the database with the parent row locked.
-- holler_request_replies_guard (migration 0005) is replaced with the same body plus the count of invite replies.
-- ---------------------------------------------------------------------------
create or replace function public.holler_request_replies_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_status text;
  v_expires timestamptz;
  v_count int;
  v_day int;
begin
  select r.status, r.expires_at into v_status, v_expires
  from public.holler_requests r
  where r.id = new.request_id
  for update;

  if v_status is distinct from 'open' or v_expires is null or v_expires <= now() then
    raise exception 'holler_request_not_open' using errcode = 'P0001';
  end if;

  select count(*) into v_count from public.holler_request_replies x where x.request_id = new.request_id;
  v_count := v_count + (select count(*) from public.holler_request_invites i where i.request_id = new.request_id and i.replied_at is not null);
  if v_count >= 5 then
    raise exception 'holler_request_reply_cap' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('holler-reply:' || new.user_id::text));
  select count(*) into v_day
  from public.holler_request_replies x
  where x.user_id = new.user_id and x.created_at > now() - interval '24 hours';
  if v_day >= 10 then
    raise exception 'holler_request_daily_cap' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.holler_request_replies_guard() from public, anon, authenticated;

-- An invite reply is recorded by setting replied_at (null -> a time). Same lock, same open and cap rule.
create or replace function public.holler_request_invites_reply_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_status text;
  v_expires timestamptz;
  v_count int;
begin
  if new.replied_at is null or old.replied_at is not null then
    return new;
  end if;

  select r.status, r.expires_at into v_status, v_expires
  from public.holler_requests r
  where r.id = new.request_id
  for update;

  if v_status is distinct from 'open' or v_expires is null or v_expires <= now() then
    raise exception 'holler_request_not_open' using errcode = 'P0001';
  end if;

  select count(*) into v_count from public.holler_request_replies x where x.request_id = new.request_id;
  v_count := v_count + (select count(*) from public.holler_request_invites i where i.request_id = new.request_id and i.replied_at is not null and i.id <> new.id);
  if v_count >= 5 then
    raise exception 'holler_request_reply_cap' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.holler_request_invites_reply_guard() from public, anon, authenticated;

drop trigger if exists holler_request_invites_reply_guard on public.holler_request_invites;
create trigger holler_request_invites_reply_guard
  before update of replied_at on public.holler_request_invites
  for each row execute function public.holler_request_invites_reply_guard();
