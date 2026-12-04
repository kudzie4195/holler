-- Holler round 47: request portal v2 (HOLLER_REQUESTS_V2, HOLLER_REQUEST_ROUTING, HOLLER_REQUEST_INVITES). OWNER RUNS THIS BY HAND.
-- Purely additive and idempotent (safe to run twice); every object is prefixed holler_. Shared Supabase project: nothing else is touched.
-- With all three switches off the app never reads or writes anything below, so the code works before and after this runs.
--
-- 1. holler_requests gets:
--    status_token_hash  sha256 of the resident status-page token (domain prefix 'holler-request:status:'), unique, like close_token_hash.
--    lang               'en' or 'es': the language the resident used, for the emails and pages Holler sends them.
--    matched_members    how many members the request was matched to when it went live (a count, no names).
--    route_state        null, or the owner queue state: 'queued' (matched nobody), 'handled', 'no_match' (closed as no match).
--    routed_at, route_done_at, route_note (the owner's own note, at most 500 characters).
-- 2. holler_request_invites: one row per business the owner invited to one request. No email address is stored, only a sha256 of it
--    (so the same address is never emailed twice for one request), the business name and place the owner typed, the language, and the
--    sha256 hashes of the single-use reply token and the opt-out token. replied_at is set when the business used its one reply.
-- 3. holler_request_optouts: sha256 of every invited address that asked never to be emailed again. Checked before every invite.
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

create unique index if not exists holler_requests_status_token_key on public.holler_requests (status_token_hash) where status_token_hash is not null;
create index if not exists holler_requests_route_idx on public.holler_requests (route_state, routed_at);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_lang_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_lang_check check (lang is null or lang in ('en', 'es'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_route_state_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests
      add constraint holler_requests_route_state_check check (route_state is null or route_state in ('queued', 'handled', 'no_match'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_route_note_len' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_route_note_len check (route_note is null or char_length(route_note) <= 500);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'holler_requests_matched_members_check' and conrelid = 'public.holler_requests'::regclass) then
    alter table public.holler_requests add constraint holler_requests_matched_members_check check (matched_members is null or matched_members >= 0);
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

-- The daily cap counts the rows of the last 24 hours.
create index if not exists holler_request_invites_created_idx on public.holler_request_invites (created_at desc);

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
