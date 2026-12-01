-- Holler 0045: the Monday recap (round 40, HOLLER_WEEKLY_RECAP). NOT APPLIED by the branch: the owner runs it. Purely additive and
-- idempotent (safe to run twice); every object is prefixed holler_. Shared Supabase project: nothing that is not holler_ is touched.
-- Numbered 0045 because 0044 is taken by the open, parked PR #44 (0044_holler_trial_waiting.sql).
--
-- 1. holler_recap_feedback: one row per member and week, the member's answer to "Did any alert turn into work last week?" from the
--    recap's one-tap link (app/api/alerts/recap, a signed link; GET shows a confirm page, only the POST writes). Stored: the member id,
--    the week (the day the recap was sent), the answer, when. Nothing else: no IP, user agent, email or match id. A second answer for the
--    same week replaces the first (the unique key, upsert).
-- 2. holler_profiles.alert_mode: null (every alert, the default) or 'recap_only' (no alert emails; the Monday recap only). Written only by
--    the service role from the recap's signed link. Read by the notify cron only while HOLLER_WEEKLY_RECAP is on.
-- 3. holler_profiles.last_recap_at: when the recap step last ran for this member (sent, or a week with nothing to say). The step runs at
--    most once per member per local week.
--
-- Service role only: RLS on with NO policies on the new table, every privilege revoked from public, anon and authenticated, and granted to
-- service_role explicitly (as 0042). A trigger deletes a member's answers when the Holler profile is deleted (account deletion keeps auth.users). The two new
-- profile columns get no column grant, so members cannot write them through the API (holler_profiles keeps its column-level grants,
-- migration 0023).
--
-- Safe before or after the code: with the switch off nothing reads or writes any of this; with it on and this not run, the recap step
-- ends with "not_ready" and sends nothing, and the link page says nothing was saved.
--
-- Owner checks after running (read only; each must run without error):
--   select count(*) from public.holler_recap_feedback;                                    -- 0
--   select count(*) from public.holler_profiles where alert_mode is not null;             -- 0
--   select count(*) from public.holler_profiles where last_recap_at is not null;          -- 0
--   select count(*) from pg_trigger where tgname = 'holler_profiles_delete_recap';      -- 1
-- Rollback (after emptying the switch):
--   drop trigger holler_profiles_delete_recap on public.holler_profiles; drop function public.holler_profiles_delete_recap();
--   drop table public.holler_recap_feedback;
--   alter table public.holler_profiles drop column alert_mode, drop column last_recap_at;

create table if not exists public.holler_recap_feedback (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  week_of date not null,
  answer text not null,
  created_at timestamptz not null default now(),
  constraint holler_recap_feedback_answer_check check (answer in ('job', 'quote', 'not_yet')),
  constraint holler_recap_feedback_week_key unique (user_id, week_of)
);

create index if not exists holler_recap_feedback_week_idx on public.holler_recap_feedback (week_of);

alter table public.holler_recap_feedback enable row level security;
revoke all on table public.holler_recap_feedback from public, anon, authenticated;
revoke all on sequence public.holler_recap_feedback_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_recap_feedback to service_role;
grant usage, select on sequence public.holler_recap_feedback_id_seq to service_role;

-- Account deletion ("Leave Holler", lib/mobile/account.ts) removes the Holler profile but keeps auth.users, so the cascade above never
-- fires. The member's answers go with the profile (same pattern as 0009 holler_profiles_delete_feedback).
create or replace function public.holler_profiles_delete_recap()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.holler_recap_feedback where user_id = old.user_id;
  return old;
end;
$$;

revoke all on function public.holler_profiles_delete_recap() from public, anon, authenticated;

drop trigger if exists holler_profiles_delete_recap on public.holler_profiles;
create trigger holler_profiles_delete_recap
  after delete on public.holler_profiles
  for each row execute function public.holler_profiles_delete_recap();

alter table public.holler_profiles add column if not exists alert_mode text;
alter table public.holler_profiles add column if not exists last_recap_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'holler_profiles_alert_mode_check') then
    alter table public.holler_profiles add constraint holler_profiles_alert_mode_check check (alert_mode is null or alert_mode in ('recap_only'));
  end if;
end $$;
