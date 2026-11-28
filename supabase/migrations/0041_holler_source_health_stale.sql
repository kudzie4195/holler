-- Round 36: holler_source_health.status may hold 'stale' (lib/signals/health.ts isStaleNoNew, switch HOLLER_STALE_SOURCE_RULE_ENABLED).
-- A daily city feed whose runs keep working but that has stored no new row for more than 5 days. OWNER MUST RUN.
-- Safe to run with the switch off: it only widens the allowed values. Until it is run, the code writes 'delayed' instead of 'stale'.
alter table public.holler_source_health drop constraint if exists holler_source_health_status_check;
alter table public.holler_source_health
  add constraint holler_source_health_status_check
  check (status = any (array['healthy'::text, 'stale'::text, 'delayed'::text, 'degraded'::text, 'unavailable'::text]));
