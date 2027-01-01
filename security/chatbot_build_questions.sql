-- =====================================================================
-- build_questions + chatbot_conversations.build_brief
-- =====================================================================
--
-- The questionnaire a customer answers before we quote a custom build.
--
-- WHY A TABLE AND NOT A TS FILE: these questions change with the market —
-- budget bands drift with prices, DDR4 stops being worth asking about, a new
-- use case appears. Every one of those is a deploy if the list is hardcoded,
-- so the list lives here and is edited from /admin/chatbot/questions.
--
-- `answer_type` drives how each channel renders it:
--   choice       buttons / list rows only
--   text         free text only
--   choice_text  buttons PLUS a free-text escape (the budget question —
--                bands cover most people, but "strict 50k" or
--                "2.7 to 2.9 lakh" is a real answer we shouldn't force into
--                the nearest band)
--
-- `brief_key` is the stable identifier an answer is stored under in
-- chatbot_conversations.build_brief. Renaming a question's LABEL is safe;
-- changing its brief_key orphans answers already collected, so don't.
--
-- Run this once in the Supabase SQL editor.
-- =====================================================================

create table if not exists public.build_questions (
  id uuid primary key default gen_random_uuid(),
  -- Stable key the answer is filed under. Never change once answers exist.
  brief_key text not null unique,
  -- Shown to the customer.
  label text not null,
  -- Optional helper line under the question.
  hint text,
  answer_type text not null default 'choice'
    check (answer_type in ('choice', 'text', 'choice_text')),
  -- [{ "id": "gaming", "label": "Gaming" }, ...] — ignored for 'text'.
  options jsonb not null default '[]'::jsonb,
  -- Placeholder for the free-text box on 'text' and 'choice_text'.
  placeholder text,
  -- Ask order. Gaps are fine; the admin UI reorders by rewriting these.
  sort_order integer not null default 0,
  -- Unticking this retires a question without losing answers already given.
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists build_questions_order
  on public.build_questions (is_active, sort_order);

alter table public.build_questions enable row level security;

-- Answers collected so far, keyed by brief_key:
--   { "purpose": "Gaming", "budget": "1 lakh - 1.5 lakh", "cpu_brand": "AMD" }
-- The engine asks only for keys that are missing, which is what stops a
-- customer being asked their budget three times across a conversation.
alter table public.chatbot_conversations
  add column if not exists build_brief jsonb;

comment on column public.chatbot_conversations.build_brief is
  'Answers to build_questions collected so far for this conversation, keyed by brief_key. NULL when no build enquiry is in progress.';

-- --------------------------------------------------------------------
-- Seed: the six questions as specified. Safe to re-run — on conflict it
-- leaves any edits made in the admin panel alone rather than resetting them.
-- --------------------------------------------------------------------
insert into public.build_questions (brief_key, label, hint, answer_type, options, placeholder, sort_order)
values
  (
    -- Ask the name early: the Izyan conversation reached 17:54 before anyone
    -- asked "What's your good name??", nearly a day in.
    'name',
    'What''s your good name?',
    null,
    'text',
    '[]'::jsonb,
    'e.g. Rahul',
    5
  ),
  (
    'purpose',
    'What will you mainly use it for?',
    null,
    'choice',
    '[{"id":"gaming","label":"Gaming"},
      {"id":"workstation","label":"Workstation"},
      {"id":"ai","label":"AI / ML"},
      {"id":"content","label":"Content creation"},
      {"id":"office","label":"Office / everyday"}]'::jsonb,
    null,
    10
  ),
  (
    -- Bands carry numeric bounds (minBudget/maxBudget) so a TAP is routed by its
    -- floor, not by parsing the label. The 1.75–2 lakh band's label still reads
    -- as 2,00,000 if parsed — which is exactly why the tap path uses minBudget
    -- (see lib/chatbot/high-value.ts isHighValueBand, and the 28 Dec misroute).
    -- maxBudget is null for the open top band.
    'budget',
    'What budget are you working with?',
    'Pick a range, or type an exact figure',
    'choice_text',
    '[{"id":"50k-1l","label":"₹50,000 – ₹1 lakh","minBudget":50000,"maxBudget":100000},
      {"id":"1-1.25l","label":"₹1 lakh – ₹1.25 lakh","minBudget":100000,"maxBudget":125000},
      {"id":"1.25-1.5l","label":"₹1.25 lakh – ₹1.5 lakh","minBudget":125000,"maxBudget":150000},
      {"id":"1.5-1.75l","label":"₹1.5 lakh – ₹1.75 lakh","minBudget":150000,"maxBudget":175000},
      {"id":"1.75-2l","label":"₹1.75 lakh – ₹2 lakh","minBudget":175000,"maxBudget":200000},
      {"id":"2l-plus","label":"₹2 lakh +","minBudget":200000,"maxBudget":null}]'::jsonb,
    'e.g. under 70k, 1.25 lakh - 1.50 lakh, strict 50k',
    20
  ),
  (
    -- Monitor + peripherals reshape what fits in the budget — it changed the
    -- whole shape of the Izyan quote and was only found by asking. Right after
    -- budget so it qualifies the figure before we ask anything technical.
    'peripherals',
    'Does that budget include a monitor, keyboard and mouse?',
    'It changes what we can fit into the build',
    'choice',
    '[{"id":"incl-peripherals","label":"Yes, include them"},
      {"id":"tower-only","label":"No, tower only"},
      {"id":"peripherals-unsure","label":"Not sure yet"}]'::jsonb,
    null,
    25
  ),
  (
    'cpu_brand',
    'Any processor preference?',
    null,
    'choice',
    '[{"id":"amd","label":"AMD"},
      {"id":"intel","label":"Intel"},
      {"id":"any","label":"No preference"}]'::jsonb,
    null,
    30
  ),
  (
    'gpu_brand',
    'Any graphics card preference?',
    null,
    'choice',
    '[{"id":"nvidia","label":"NVIDIA"},
      {"id":"amd","label":"AMD"},
      {"id":"any","label":"No preference"}]'::jsonb,
    null,
    40
  ),
  (
    'platform',
    'DDR4 or DDR5?',
    'This sets the platform, not just the memory',
    'choice',
    '[{"id":"ddr4","label":"DDR4"},
      {"id":"ddr5","label":"DDR5"},
      {"id":"any","label":"No preference"}]'::jsonb,
    null,
    50
  ),
  (
    'colour',
    'Preferred colour?',
    null,
    'choice',
    '[{"id":"black","label":"Black"},
      {"id":"white","label":"White"},
      {"id":"any","label":"No preference"}]'::jsonb,
    null,
    60
  ),
  (
    -- Asked AFTER budget and use case, never before — asking for an address up
    -- front reads as intrusive and loses people. Drives BOTH the GST split
    -- (pincode -> state, see pincode_states) and the delivery charge, so one
    -- question answers two downstream needs. Pincode alone is enough to quote;
    -- the full address is collected at order time.
    'pincode',
    'Which pincode should we deliver to?',
    'Just the 6-digit code — it sets delivery charges and GST',
    'text',
    '[]'::jsonb,
    'e.g. 151001',
    70
  )
on conflict (brief_key) do nothing;

-- --------------------------------------------------------------------
-- Migration for databases seeded before the band change (Phase 0).
-- The INSERT above uses ON CONFLICT DO NOTHING, so an existing 'budget' row
-- keeps its OLD bands. This brings it to the new six bands WITH numeric bounds.
-- Idempotent: re-running just rewrites the same options. The three new
-- questions (name, peripherals, pincode) are added by the INSERT above since
-- their brief_keys don't conflict.
-- --------------------------------------------------------------------
update public.build_questions
set
  options = '[{"id":"50k-1l","label":"₹50,000 – ₹1 lakh","minBudget":50000,"maxBudget":100000},
    {"id":"1-1.25l","label":"₹1 lakh – ₹1.25 lakh","minBudget":100000,"maxBudget":125000},
    {"id":"1.25-1.5l","label":"₹1.25 lakh – ₹1.5 lakh","minBudget":125000,"maxBudget":150000},
    {"id":"1.5-1.75l","label":"₹1.5 lakh – ₹1.75 lakh","minBudget":150000,"maxBudget":175000},
    {"id":"1.75-2l","label":"₹1.75 lakh – ₹2 lakh","minBudget":175000,"maxBudget":200000},
    {"id":"2l-plus","label":"₹2 lakh +","minBudget":200000,"maxBudget":null}]'::jsonb,
  updated_at = now()
where brief_key = 'budget';
