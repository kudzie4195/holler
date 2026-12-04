-- Holler 0048: the site feedback form. Round 49. NOT APPLIED by the branch: the owner runs it. Purely additive and idempotent (safe to run
-- twice); every object is prefixed holler_. Shared Supabase project: nothing that is not holler_ is touched.
--
-- One row per answer to the "Feedback" form (the button on every page, /feedback and /es/feedback), written by the app only while
-- HOLLER_FEEDBACK_WIDGET is on (POST /api/site-feedback, lib/site-feedback/service.ts). Every question is optional; the app refuses an
-- answer with none filled in (lib/site-feedback/model.ts parseFeedback), so no CHECK says so here: the yearly wipe below empties
-- message, and a row whose only answer was the message must still be valid afterwards.
--
-- Stored: when, the member's user id (signed in) or nothing, the language, the page path it was sent from (no query string, no host), the
-- missing trade (a Holler trade id or 'other' with up to 80 characters of the visitor's own words), the phone app answer, the place (ZIP or
-- city, up to 80 characters), the message (up to 1,000 characters), the email (signed-out visitors only, and only if they typed one) and
-- when the owner marked it handled. NOT stored: IP address, user agent, cookie, session id. The IP is used only by the rate limiter (keyed
-- hash in the existing limiter table, holler_rate_limits).
--
-- Retention: email and message are set to null 365 days after the answer, by the lifecycle cron's 04:xx UTC run whatever the switch says
-- (lib/site-feedback/service.ts purgeOldFeedback), or by hand with holler_feedback_purge() below. A member who deletes their account
-- (Settings > Delete account removes the Holler profile) loses their rows with it (trigger below), as their "Coming next" picks do (0008).
--
-- Service role only: RLS on with NO policies, every privilege revoked from public, anon and authenticated.
-- Safe to apply before or after the code: old code never touches the table; new code treats a missing table as a failed save ("nothing was
-- saved, try again"), an owner page that says the migration is missing, and a health line that says the same.
-- Owner check after running:
--   select count(*), count(*) filter (where handled_at is null) as unhandled from public.holler_feedback;

create table if not exists public.holler_feedback (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete cascade,
  lang text not null default 'en',
  page_path text not null default '/',
  missing_trade text,
  missing_trade_other text,
  app_choice text,
  place text,
  message text,
  email text,
  handled_at timestamptz,
  constraint holler_feedback_lang_check check (lang in ('en', 'es')),
  constraint holler_feedback_page_path_check check (page_path ~ '^/' and char_length(page_path) <= 200 and position('?' in page_path) = 0 and position('#' in page_path) = 0),
  constraint holler_feedback_missing_trade_check check (missing_trade is null or missing_trade ~ '^[a-z0-9-]{1,40}$'),
  constraint holler_feedback_missing_trade_other_check check (missing_trade_other is null or (missing_trade = 'other' and char_length(missing_trade_other) <= 80)),
  constraint holler_feedback_app_choice_check check (app_choice is null or app_choice in ('iphone', 'android', 'web', 'unsure')),
  constraint holler_feedback_place_check check (place is null or char_length(place) <= 80),
  constraint holler_feedback_message_check check (message is null or char_length(message) <= 1000),
  constraint holler_feedback_email_check check (email is null or (char_length(email) <= 254 and user_id is null))
);

-- The owner page reads newest first; the health line reads the last 24 hours; the wipe reads by age.
create index if not exists holler_feedback_created_idx on public.holler_feedback (created_at);
create index if not exists holler_feedback_user_idx on public.holler_feedback (user_id) where user_id is not null;

alter table public.holler_feedback enable row level security;
revoke all on table public.holler_feedback from public, anon, authenticated;
revoke all on sequence public.holler_feedback_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_feedback to service_role;
grant usage, select on sequence public.holler_feedback_id_seq to service_role;

-- Account deletion: Settings > Delete account removes the Holler profile but keeps the shared sign-in (auth.users), so the cascade above
-- never fires. This deletes the member's feedback with the profile, as 0008 does for "Coming next" picks. Its name is new on purpose:
-- holler_profiles_delete_feedback belongs to 0009 (alert feedback, holler_signal_feedback) and must never be replaced
-- (tests/ops/migration-names.test.ts).
create or replace function public.holler_profiles_delete_site_feedback()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.holler_feedback where user_id = old.user_id;
  return old;
end;
$$;

revoke all on function public.holler_profiles_delete_site_feedback() from public, anon, authenticated;

drop trigger if exists holler_profiles_delete_site_feedback on public.holler_profiles;
create trigger holler_profiles_delete_site_feedback
  after delete on public.holler_profiles
  for each row execute function public.holler_profiles_delete_site_feedback();

-- The yearly wipe by hand (the app runs the same update daily). Returns the number of rows changed.
create or replace function public.holler_feedback_purge(p_days int default 365)
returns bigint
language sql
security definer
set search_path = public, pg_temp
as $$
  with w as (
    update public.holler_feedback
       set email = null, message = null
     where created_at < now() - make_interval(days => greatest(p_days, 1))
       and (email is not null or message is not null)
    returning 1
  )
  select count(*) from w;
$$;

revoke all on function public.holler_feedback_purge(int) from public, anon, authenticated;
grant execute on function public.holler_feedback_purge(int) to service_role;
