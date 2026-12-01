-- Holler 0043: the /check outcome log. Round 38. NOT APPLIED by the branch: the owner runs it. Purely additive and idempotent (safe to run
-- twice); every object is prefixed holler_. Shared Supabase project: nothing that is not holler_ is touched.
--
-- One row per /check answer (the website, English and Spanish) and per sign-up coverage line, written by the app only while
-- HOLLER_CHECK_LOG_ENABLED is on (lib/check/log.ts). It exists to learn where demand is: which trade and ZIP pairs are asked for most that
-- Holler cannot yet serve (verdict limited, storm, waitlist, outside, no_data), and how many of those visitors opened the sign-up page.
--
-- Stored: when, the trade id, the 5-digit ZIP, the measured centre (metro or cell id, null when none is near), the verdict, the language, the
-- surface ('check' or 'signup'), and an opaque random check_id that the sign-up button carries (the sign-up page stamps signup_started_at
-- when it opens with that id). NOT stored: IP address, user agent, email, name, cookie, session id, account id. check_id is made fresh for
-- every answer and is in no cookie and no account. The time is stored rounded down to the hour. This is not anonymous data: a row from the
-- sign-up coverage line could be matched to a sign-up by trade, ZIP and hour (nothing in the app does that). There is no foreign key to
-- auth.users on purpose.
--
-- The verdict column carries a CHECK constraint, as does every shaped column (live constraints were read from pg_constraint on 2026-12-01
-- for the tables this round writes: holler_events, holler_lifecycle_sends, holler_profiles; this table is new). The app validates every value
-- against the same shapes before it writes (lib/check/log.ts buildCheckLogRow), so a row the database would refuse is never sent.
--
-- Service role only: RLS on with NO policies, every privilege revoked from public, anon and authenticated.
-- Retention: 180 days. The hourly lifecycle cron (/api/cron/lifecycle) deletes older rows at 04:xx UTC whatever the switch says (as long as this table
-- exists), through the app; holler_check_log_prune(p_days) below does the same by hand and can be put on pg_cron by the owner if wanted (not needed).
--
-- Safe to apply before or after the code: old code never touches the table, and the new code treats a missing table as an error it counts
-- and swallows (the /check page is never slower or broken by the log).
-- Owner check after running:
--   select verdict, count(*) from public.holler_check_log where created_at > now() - interval '7 days' group by 1 order by 2 desc;

create table if not exists public.holler_check_log (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  surface text not null,
  lang text not null,
  trade text not null,
  zip text not null,
  cell text,
  verdict text not null,
  check_id text,
  signup_started_at timestamptz,
  constraint holler_check_log_surface_check check (surface in ('check', 'signup')),
  constraint holler_check_log_lang_check check (lang in ('en', 'es')),
  constraint holler_check_log_trade_check check (trade ~ '^[a-z0-9-]{1,40}$'),
  constraint holler_check_log_zip_check check (zip ~ '^[0-9]{5}$'),
  constraint holler_check_log_cell_check check (cell is null or cell ~ '^[a-z0-9-]{1,40}$'),
  constraint holler_check_log_verdict_check check (verdict in ('live', 'limited', 'storm', 'waitlist', 'outside', 'no_data')),
  constraint holler_check_log_check_id_check check (check_id is null or check_id ~ '^[A-Za-z0-9_-]{16,32}$')
);

-- The owner view reads the last 30 days by verdict and by trade and ZIP; the prune reads by age; the sign-up stamp finds its row by id.
create index if not exists holler_check_log_created_idx on public.holler_check_log (created_at);
create index if not exists holler_check_log_verdict_idx on public.holler_check_log (verdict, created_at);
create unique index if not exists holler_check_log_check_id_idx on public.holler_check_log (check_id) where check_id is not null;

alter table public.holler_check_log enable row level security;
revoke all on table public.holler_check_log from public, anon, authenticated;
revoke all on sequence public.holler_check_log_id_seq from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_check_log to service_role;
grant usage, select on sequence public.holler_check_log_id_seq to service_role;

create or replace function public.holler_check_log_prune(p_days int default 180)
returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_deleted bigint;
begin
  delete from public.holler_check_log where created_at < now() - make_interval(days => greatest(p_days, 30));
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.holler_check_log_prune(int) from public, anon, authenticated;
grant execute on function public.holler_check_log_prune(int) to service_role;
