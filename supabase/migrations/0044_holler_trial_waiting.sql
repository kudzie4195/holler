-- Holler 0044: the waiting trial. Round 38. OWNER MUST RUN. NOT APPLIED by the branch. Purely additive and idempotent (safe to run twice);
-- every object is prefixed holler_. Shared Supabase project: nothing that is not holler_ is touched.
--
-- One row per member whose free trial waits until their area is live (written by the app only while HOLLER_TRIAL_WAITS_ENABLED is on):
--   started_at IS NULL      the member signed up for a trade and ZIP that is not live yet. The trial clock has NOT started, nothing is charged.
--   started_at IS NOT NULL  the area went live (or the member changed trade or ZIP to a live one) and the full trial started at that moment.
-- The profile's trial_ends_at holds a far-future placeholder while the row is unstarted; the app never shows it and never charges on it.
-- Activation (lib/trial-wait/state.ts) claims the row with "update ... where started_at is null", so a repeated run cannot start twice.
--
-- Stored: the member's own sign-up ZIP and trade (already on their profile), the cell id near them (null when none), the verdict at sign-up
-- (limited, storm, waitlist, outside or no_data; never live, a live area does not wait), and the times of the sign-up, the wait, the welcome
-- email and the "your area is live" email. NOT stored: anything not already on the profile. No email address is copied here.
--
-- Live constraints were read from pg_constraint on 2026-12-01 for the tables this round also writes (holler_profiles, holler_lifecycle_sends,
-- holler_events); this table is new, and every shaped column below has a CHECK that the app validates against before it writes.
-- Service role only: RLS on with NO policies, every privilege revoked from public, anon and authenticated.
--
-- Safe to apply before or after the code: with the switch off nothing reads this table. With the switch on and the table missing, the app
-- treats every member as not waiting (a missing table is never a lock-out and never a charge) and logs one line per request.
-- Owner check after running:
--   select verdict, count(*) filter (where started_at is null) as waiting, count(*) filter (where started_at is not null) as started
--   from public.holler_trial_waiting group by 1 order by 2 desc;

create table if not exists public.holler_trial_waiting (
  user_id uuid primary key references auth.users(id) on delete cascade,
  zip text not null,
  trade text not null,
  cell text,
  verdict text not null,
  signed_up_at timestamptz not null,
  waiting_since timestamptz not null default now(),
  welcome_sent_at timestamptz,
  started_at timestamptz,
  live_sent_at timestamptz,
  constraint holler_trial_waiting_zip_check check (zip ~ '^[0-9]{5}$'),
  constraint holler_trial_waiting_trade_check check (trade ~ '^[a-z0-9-]{1,40}$'),
  constraint holler_trial_waiting_cell_check check (cell is null or cell ~ '^[a-z0-9-]{1,40}$'),
  constraint holler_trial_waiting_verdict_check check (verdict in ('limited', 'storm', 'waitlist', 'outside', 'no_data'))
);

-- The hourly pass reads the members still waiting, and the started ones whose "your area is live" email is not sent yet.
create index if not exists holler_trial_waiting_unstarted_idx on public.holler_trial_waiting (waiting_since) where started_at is null;
create index if not exists holler_trial_waiting_live_unsent_idx on public.holler_trial_waiting (started_at) where started_at is not null and live_sent_at is null;

alter table public.holler_trial_waiting enable row level security;
revoke all on table public.holler_trial_waiting from public, anon, authenticated;
grant select, insert, update, delete on table public.holler_trial_waiting to service_role;
