-- Holler 0046: acting on a card (round 44, HOLLER_ACT_ON_CARD). NOT APPLIED by the branch: the owner runs it. Purely additive and
-- idempotent (safe to run twice); every object is prefixed holler_. Shared Supabase project: nothing that is not holler_ is touched.
--
-- Why a new table (the brief asked to reuse the existing storage if it fits; it does not):
--   - holler_matches has no timestamp for when a card was marked "I'm on it" (status 'saved'), and the follow-up email is timed from it.
--   - holler_signal_feedback.verdict allows useful / not_relevant / led_to_work only, and its dollar amount only with led_to_work.
--   - holler_outcome_asks.answer allows yes / no / not_yet only. "Sent a quote" has no value in either table, and reusing not_yet for it
--     would count every old "Not yet" answer as a quote in the member's monthly results.
--   "Got the job" with an amount IS stored in the existing table too (holler_signal_feedback: led_to_work + job_value_usd), so the
--   owner's conversion view (holler_conversion_by_source, 0015) keeps counting jobs.
--
-- holler_act_outcomes: one row per member per match.
--   on_it_at     when the member last tapped "I'm on it" (the follow-up email is timed from it; bids from their due date).
--   due_on       bids only: the bid's due day, copied from the record when the member tapped "I'm on it" (the follow-up asks the day after).
--   outcome      the one answer to "How did it go?": job, quote or no_luck. value_usd: optional whole dollars, with job only.
--   answered_at  when it was answered; answered_via 'feed' (the card) or 'email' (the signed follow-up link).
--   asked_at     when the follow-up email asked (once per match: a set asked_at is never asked again).
--   reminded_at  bids only: when the alert email carried the "Due Wed: <title>" line (once per bid).
-- Nothing else: no free text, no address, no name, no IP or user agent.
--
-- Service role only for writes: RLS on, members may SELECT their own rows (the feed shows their answer), and every write goes through the
-- server, which checks that the match is the member's own first (app/app/actions.ts) or holds a signed link (app/api/act/outcome). A
-- trigger deletes the member's rows when the Holler profile is deleted (Leave Holler keeps auth.users), as 0009 and 0045 do.
--
-- Safe before or after the code: with the switch off nothing reads or writes this table; with it on and this not run, every read fails
-- soft (no answers, no reminders, no follow-ups, no results line) and an answer from the card says it could not be saved.
--
-- Owner checks after running (read only; each must run without error):
--   select count(*) from public.holler_act_outcomes;                                       -- 0
--   select count(*) from pg_trigger where tgname = 'holler_profiles_delete_act';           -- 1
--   select relrowsecurity from pg_class where relname = 'holler_act_outcomes';             -- true
-- Rollback (after emptying the switch):
--   drop trigger holler_profiles_delete_act on public.holler_profiles; drop function public.holler_profiles_delete_act();
--   drop table public.holler_act_outcomes;

create table if not exists public.holler_act_outcomes (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  match_id bigint not null references public.holler_matches (id) on delete cascade,
  signal_id bigint not null references public.holler_signals (id) on delete cascade,
  on_it_at timestamptz,
  due_on date,
  outcome text,
  value_usd int,
  answered_at timestamptz,
  answered_via text,
  asked_at timestamptz,
  reminded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint holler_act_outcomes_match_key unique (user_id, match_id),
  constraint holler_act_outcomes_outcome_check check (outcome is null or outcome in ('job', 'quote', 'no_luck')),
  constraint holler_act_outcomes_value_check check (value_usd is null or (value_usd between 0 and 1000000 and outcome = 'job')),
  constraint holler_act_outcomes_answered_pair check ((outcome is null) = (answered_at is null)),
  constraint holler_act_outcomes_via_check check (answered_via is null or answered_via in ('feed', 'email'))
);

create index if not exists holler_act_outcomes_user_answered_idx on public.holler_act_outcomes (user_id, answered_at);
-- A table made by an earlier draft of this file (before due_on) gets the column; a no-op otherwise.
alter table public.holler_act_outcomes add column if not exists due_on date;

-- The follow-up's two candidate reads (lib/act/followup.ts): unanswered, never asked, by "I'm on it" time and by a bid's due day.
create index if not exists holler_act_outcomes_on_it_idx on public.holler_act_outcomes (on_it_at) where outcome is null and asked_at is null;
create index if not exists holler_act_outcomes_due_idx on public.holler_act_outcomes (due_on) where outcome is null and asked_at is null;
create index if not exists holler_act_outcomes_signal_idx on public.holler_act_outcomes (signal_id);

drop trigger if exists holler_act_outcomes_set_updated_at on public.holler_act_outcomes;
create trigger holler_act_outcomes_set_updated_at
  before update on public.holler_act_outcomes
  for each row execute function public.holler_set_updated_at();

alter table public.holler_act_outcomes enable row level security;
revoke all on table public.holler_act_outcomes from public, anon, authenticated;
revoke all on sequence public.holler_act_outcomes_id_seq from public, anon, authenticated;
grant select on table public.holler_act_outcomes to authenticated;
grant select, insert, update, delete on table public.holler_act_outcomes to service_role;
grant usage, select on sequence public.holler_act_outcomes_id_seq to service_role;

drop policy if exists holler_act_outcomes_select_own on public.holler_act_outcomes;
create policy holler_act_outcomes_select_own on public.holler_act_outcomes
  for select to authenticated using (auth.uid() = user_id);

create or replace function public.holler_profiles_delete_act()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.holler_act_outcomes where user_id = old.user_id;
  return old;
end;
$$;

revoke all on function public.holler_profiles_delete_act() from public, anon, authenticated;

drop trigger if exists holler_profiles_delete_act on public.holler_profiles;
create trigger holler_profiles_delete_act
  after delete on public.holler_profiles
  for each row execute function public.holler_profiles_delete_act();
