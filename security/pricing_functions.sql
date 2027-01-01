-- =====================================================================
-- Pricing: category_margin_rules + compute_selling_price (CANONICAL COPY)
-- =====================================================================
-- These existed ONLY in the Supabase database, created by hand, with no copy in
-- version control (docs/QUOTATION_AUTOMATION_DESIGN.md §7.1). This file records
-- what the database is supposed to contain so there is a single canonical
-- definition, and so /api/admin/pricing/preview can call rpc(compute_selling_price)
-- instead of a hand-written replica drifting from the SQL.
--
-- ⚠ APPLY DELIBERATELY. `create or replace function` below changes the LIVE
-- function. A BEFORE trigger on products derives `products.price` from
-- `distributor_price` using this function, so replacing it RE-PRICES THE
-- CATALOGUE on the next write to each product. The rounding here is the new
-- 49/99-only rule (blueprint §5.1), which SUPERSEDES the old 49/99/149 tier.
-- /api/admin/pricing/preview calls whatever function is live via rpc(), so
-- previews always match production whether or not you have applied this yet.
--
-- The one input ever written is products.distributor_price (cost). Never write
-- products.price or configurator_name — both are trigger-derived.
-- =====================================================================

-- ---------------------------------------------------------------------
-- category_margin_rules — per-category markup. margin_pct nullable (falls back
-- to app_settings.default_margin_pct, then 0.05). min_margin is a FLOOR applied
-- with GREATEST, never additive — and it represents the per-item delivery cost
-- if that product were bought alone, not a profit floor (§5.2).
-- ---------------------------------------------------------------------
create table if not exists public.category_margin_rules (
  category   text primary key,
  margin_pct numeric,                    -- null -> use the default
  min_margin numeric not null default 0  -- GREATEST floor, not additive
);
alter table public.category_margin_rules enable row level security;

-- ---------------------------------------------------------------------
-- compute_selling_price(cost, category)
--
--   markup = GREATEST(margin_pct * cost, min_margin)
--   raw    = cost + markup
--   r      = ceil(raw)                 -- ceil first: kills the fractional case
--   base   = floor(r / 100) * 100
--   SP     = (r <= base + 49) ? base + 49 : base + 99
--
-- Why ceil removes the old 149 tier: for an integer r, r - base is 0..99, so
-- base+99 always covers it — no third tier can ever be needed, and there is no
-- path that rounds DOWN below cost+markup.
-- ---------------------------------------------------------------------
-- Signature MATCHES the existing live function exactly — same return type
-- (`numeric`) AND same parameter names (`p_cost`, `p_category`). `create or
-- replace` cannot change either, and the live function (which the products
-- BEFORE trigger depends on) uses these; renaming would force a
-- DROP ... CASCADE that takes the trigger with it. Values are whole rupees
-- regardless (base + 49/99).
create or replace function public.compute_selling_price(p_cost numeric, p_category text)
returns numeric
language plpgsql
stable
as $$
declare
  pct          numeric;
  floor_margin numeric;
  raw          numeric;
  r            integer;
  base         integer;
begin
  if p_cost is null or p_cost <= 0 then
    return 0;
  end if;

  select cmr.margin_pct, cmr.min_margin
    into pct, floor_margin
    from public.category_margin_rules cmr
    where cmr.category = p_category;

  if pct is null then
    select value::numeric into pct from public.app_settings where key = 'default_margin_pct';
  end if;
  if pct is null then pct := 0.05; end if;
  if floor_margin is null then floor_margin := 0; end if;

  raw  := p_cost + greatest(pct * p_cost, floor_margin);
  r    := ceil(raw);
  base := (r / 100) * 100;   -- integer division floors (r is positive)

  if r <= base + 49 then
    return base + 49;
  else
    return base + 99;
  end if;
end;
$$;

-- Worked example: cost 10000, pct 0.05, min_margin 1500 →
--   markup = GREATEST(500, 1500) = 1500 → raw 11500 → r 11500 → base 11500
--   → 11500 <= 11549 → 11549.

do $$ begin raise notice 'pricing_functions: ready.'; end $$;
