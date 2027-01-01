-- =====================================================================
-- Multi-carrier shipping — schema additions
-- =====================================================================
-- Additive, idempotent. Extends the existing Blue Dart shipping schema
-- (security/shipping_schema.sql) so the shipment step can book EITHER
-- Delhivery (the new default) OR Blue Dart, with an explicit COD mode.
--
-- Run AFTER security/shipping_schema.sql. Safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Per-shipment carrier metadata on orders
-- ---------------------------------------------------------------------
-- `carrier` already exists (default 'bluedart'). New installs should default
-- to Delhivery; existing rows are left untouched (only the column default moves).
alter table public.orders alter column carrier set default 'delhivery';

-- The payment mode the shipment was BOOKED with: 'prepaid' | 'cod'. This is the
-- carrier-facing flag (derived from the order's payment_mode at booking time) and
-- is distinct from the order's own payment_mode so a COD gate decision is recorded.
alter table public.orders add column if not exists shipment_payment text;  -- 'prepaid' | 'cod'

-- Raw, carrier-specific booking response (AWB, sort code, label ref, etc.) kept
-- for audit / re-print / debugging without polluting typed columns.
alter table public.orders add column if not exists carrier_meta jsonb;

-- The rate quote captured at booking time: { carrier, total, currency, transit, at }.
alter table public.orders add column if not exists rate_snapshot jsonb;

-- ---------------------------------------------------------------------
-- 2. Carrier on the unified pickups log
-- ---------------------------------------------------------------------
alter table public.pickups add column if not exists carrier text default 'delhivery';

-- ---------------------------------------------------------------------
-- 3. Settings — default carrier + Delhivery origin
-- ---------------------------------------------------------------------
-- app_settings is (key text primary key, value text). Seed the default carrier
-- and a Delhivery pickup-location name (must match a location registered in the
-- Delhivery One dashboard). Idempotent: do nothing if the key already exists.
insert into public.app_settings (key, value) values
  ('default_carrier', 'delhivery')
on conflict (key) do nothing;

insert into public.app_settings (key, value) values
  ('delhivery_pickup_name', '')        -- registered warehouse/pickup name in Delhivery One
on conflict (key) do nothing;

-- =====================================================================
-- Environment variables to set (Vercel / .env) for Delhivery One:
--   DELHIVERY_API_BASE      e.g. https://track.delhivery.com   (prod)
--                                https://staging-express.delhivery.com (staging)
--   DELHIVERY_API_TOKEN     the API token from Delhivery One → Settings → API
--   DELHIVERY_PICKUP_NAME   registered pickup/warehouse name (overrides the setting above)
--   DELHIVERY_CLIENT_NAME   your registered client name (appears on some payloads)
--
-- Blue Dart env (already documented in lib/shipping/bluedart.ts) is unchanged.
-- =====================================================================
