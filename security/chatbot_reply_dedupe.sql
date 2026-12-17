-- =====================================================================
-- chatbot_reply_dedupe — one human reply, sent at most once
-- =====================================================================
--
-- WHY: the Android console queues replies and retries them when signal
-- returns. A retry after an ambiguous timeout (the request reached us, the
-- response never reached the phone) would otherwise send the customer the
-- same message twice. On a phone in a lift that isn't an edge case, it's
-- Tuesday.
--
-- The app generates a client_id per reply and sends it with every attempt.
-- The reply route claims the id here BEFORE calling the Graph API; the
-- primary key makes the insert itself the lock, the same idea as
-- claimHandoff(). A second attempt finds the row and is told what happened
-- to the first instead of sending again.
--
-- status:
--   sending — claimed, Graph call in progress (or the function died mid-send,
--             in which case nobody can know whether the customer got it)
--   sent    — Graph API accepted it; never send again under this id
--   failed  — Graph API refused it; a retry may reclaim the id
--
-- Rows are tiny. Prune after a month if it ever matters; nothing reads old ones.
--
-- Run this once in the Supabase SQL editor. Safe to re-run.
-- =====================================================================

create table if not exists public.chatbot_reply_dedupe (
  client_id text primary key,
  conversation_id uuid not null references public.chatbot_conversations(id) on delete cascade,
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Service role only (supabaseAdmin in the reply route). No policies on
-- purpose, same posture as admin_push_subscriptions.
alter table public.chatbot_reply_dedupe enable row level security;
