-- =====================================================================
-- ops_check_state — what the ops monitor last decided about each check
-- =====================================================================
--
-- SAFE TO RE-RUN.
--
-- WHY: the monitor must alert on STATE CHANGE (first failure, recovery), not
-- on every run. Posting "still broken" every 15 minutes trains the owner to
-- mute the channel — the failure mode this whole project exists to prevent
-- (the email webhook sat dead for three weeks with nobody looking). To know a
-- failure is "first", each run needs to remember the previous one, and a
-- serverless function has no memory of its own.
-- =====================================================================

create table if not exists public.ops_check_state (
  check_key text primary key,
  status text not null default 'ok' check (status in ('ok', 'failing')),
  failing_since timestamptz,
  last_detail text,
  last_checked_at timestamptz not null default now(),
  -- When we last told the owner it was failing. Null while failing means the
  -- alert is still owed (e.g. held for quiet hours).
  alerted_at timestamptz
);

alter table public.ops_check_state enable row level security;
