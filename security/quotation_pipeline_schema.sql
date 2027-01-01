-- =====================================================================
-- Quotation pipeline — Phase 1 migrations
-- =====================================================================
-- SAFE TO RE-RUN. Every statement is guarded (add column if not exists /
-- create table if not exists / on conflict do nothing). Nothing is dropped.
--
-- Spec: docs/QUOTATION_SYSTEM_BLUEPRINT.md §2; work list
-- docs/QUOTATION_WEBSITE_CHANGES.md Phase 1. The pricing function +
-- category_margin_rules live in security/pricing_functions.sql (committed
-- alongside this, since they existed only in the DB before).
--
-- Run once in the Supabase SQL editor.
-- =====================================================================

-- ---------------------------------------------------------------------
-- quotations — the pipeline state + provenance. `status` is UNCHANGED
-- (draft | final); `final` still means "sent". pipeline_status is the real
-- state machine (§3). Prices stay snapshotted in `data` (keep that).
-- ---------------------------------------------------------------------
alter table public.quotations add column if not exists pipeline_status text not null default 'draft'
  check (pipeline_status in ('draft','awaiting_approval','changes_requested','approved','sent','accepted','expired'));
alter table public.quotations add column if not exists source text not null default 'admin'
  check (source in ('admin','chatbot'));
alter table public.quotations add column if not exists conversation_id uuid references public.chatbot_conversations(id) on delete set null; -- the link that didn't exist before
alter table public.quotations add column if not exists sourcing_request_id uuid references public.sourcing_requests(id) on delete set null;
alter table public.quotations add column if not exists pricing_mode text not null default 'percent_only'
  check (pricing_mode in ('percent_only','include_base'));
alter table public.quotations add column if not exists delivery_amount numeric;
-- A build quote cannot be sent until delivery is confirmed (amount varies by destination).
alter table public.quotations add column if not exists delivery_confirmed boolean not null default false;
alter table public.quotations add column if not exists sent_at timestamptz;
alter table public.quotations add column if not exists sent_channel text;

create index if not exists idx_quotations_pipeline on public.quotations (pipeline_status);
create index if not exists idx_quotations_conversation on public.quotations (conversation_id);

-- NOTE on line traceability (§7.2, resolved): each line in quotations.data.cats
-- must carry `productId` (null for manual lines) so a quote traces back to the
-- catalogue. The snapshot price stays authoritative; productId is informational.
-- The builder's Part type already carries it — nothing to migrate, kept as a note.

-- ---------------------------------------------------------------------
-- sourcing_requests — SLA bookkeeping (§5.4). Existing status machine kept.
-- ---------------------------------------------------------------------
alter table public.sourcing_requests add column if not exists due_at timestamptz;       -- business-hours deadline
alter table public.sourcing_requests add column if not exists nudged_at timestamptz;    -- when the approver was nudged on breach
alter table public.sourcing_requests add column if not exists dispatched_at timestamptz;-- when the request template actually went out

-- ---------------------------------------------------------------------
-- product_aliases — distributor shorthand -> an EXISTING catalogue product.
-- Written each time a human resolves a shorthand in the review screen, so
-- matching improves with use instead of starting from zero forever. Separate
-- from `nickname` (which names a draft product). §4.2.
-- ---------------------------------------------------------------------
create table if not exists public.product_aliases (
  id uuid primary key default gen_random_uuid(),
  alias text not null,                 -- stored lowercased by the writing route
  product_id uuid not null references public.products(id) on delete cascade,
  created_by uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists idx_product_aliases_alias on public.product_aliases (lower(alias));
create index if not exists idx_product_aliases_product on public.product_aliases (product_id);
alter table public.product_aliases enable row level security;

-- ---------------------------------------------------------------------
-- pincode_states — verified pincode RANGE -> state, for the GST split (§5.3 /
-- §6.0). Range-based, NOT a prefix rule: Chandigarh 160xxx is a Union
-- Territory, NOT Punjab, so those customers are inter-state (IGST). Anything
-- UNMATCHED defaults to 'outside' in code (the safe default — IGST on an
-- intra-state sale is a correctable billing error, not an under-collection).
-- ---------------------------------------------------------------------
create table if not exists public.pincode_states (
  id uuid primary key default gen_random_uuid(),
  pincode_low integer not null,        -- inclusive 6-digit bounds
  pincode_high integer not null,
  state text not null,
  is_union_territory boolean not null default false
);
create index if not exists idx_pincode_states_range on public.pincode_states (pincode_low, pincode_high);
alter table public.pincode_states enable row level security;

-- Seed: the business sits in Bathinda (151xxx). Chandigarh (UT) is seeded
-- explicitly because it's the named hazard and will be a common customer
-- origin. The Punjab ranges below are the clearly-Punjab blocks (140xxx–148xxx,
-- 151xxx–152xxx); gaps (149/150/153–159) are intentionally left UNMATCHED so
-- they default to `outside` (IGST) — safe. ⚠ COMPLETE THIS from a verified PIN
-- directory before relying on it for every Punjab customer; a missing Punjab
-- range only means a correctable over-charge, never an under-charge.
insert into public.pincode_states (pincode_low, pincode_high, state, is_union_territory)
values
  (160000, 160999, 'Chandigarh', true),   -- UT — inter-state (IGST), NOT Punjab
  (140000, 148999, 'Punjab', false),       -- Mohali, Ludhiana, Amritsar, Jalandhar, Patiala, Sangrur…
  (151000, 152999, 'Punjab', false)        -- Bathinda (home), Ferozepur, Fazilka…
on conflict do nothing;

-- ---------------------------------------------------------------------
-- app_settings keys (§5.4 / §6.1). Stored as text; read at evaluation time so
-- toggling takes effect without a deploy. default_margin_pct already exists.
-- ---------------------------------------------------------------------
insert into public.app_settings (key, value) values
  ('sunday_is_working_day', 'false'),
  ('gst_rate', '0.18'),
  ('work_day_start', '09:00'),
  ('work_day_end', '18:00'),
  ('sourcing_sla_hours', '5')
on conflict (key) do nothing;

do $$ begin raise notice 'quotation_pipeline_schema: ready.'; end $$;
