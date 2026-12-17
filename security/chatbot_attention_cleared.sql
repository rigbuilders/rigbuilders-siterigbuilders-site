-- =====================================================================
-- chatbot_conversations.attention_cleared_at — "resolved, keep the bot off"
-- =====================================================================
--
-- WHY: handed_off did two jobs at once. It silenced the bot, and it marked
-- the conversation as waiting on a person. Some conversations are finished
-- (order confirmed, supplier answered, a chat with a friend) where neither
-- the bot nor a person should do anything more. Resuming the bot meant it
-- would answer a "thanks!" with a sales pitch; leaving it handed_off kept it
-- in the "needs a person" count forever, and a count that's always
-- non-zero stops being read.
--
-- So handed_off keeps silencing the bot, and this column records when a
-- person marked it resolved. The Android console treats a handed_off
-- conversation as needing a person only if the customer has written since
-- this time (or it was never set). A new customer message always brings it
-- back: the bot is silent, so if nobody is flagged, nobody answers.
--
-- Set only by PATCH /api/admin/chatbot/conversations/:id with
-- { status: "handed_off", resolved: true }. Any other status change through
-- that route clears it.
--
-- Run this once in the Supabase SQL editor. Safe to re-run.
-- Run it BEFORE deploying the matching API change: the list and thread
-- endpoints select this column and fail without it.
-- =====================================================================

alter table public.chatbot_conversations
  add column if not exists attention_cleared_at timestamptz;
