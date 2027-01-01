-- =====================================================================
-- Backfill the customers directory from website orders
-- =====================================================================
-- The website checkout used to skip the `customers` table (fixed in
-- app/api/payment/verify — step 4.7), so web buyers placed before that fix
-- have an order but no customer row. This inserts them.
--
-- Safe + idempotent: dedupes by email (the unique index) then by phone, and
-- only inserts buyers not already in the directory. Newest order wins for the
-- name / phone / address. Re-running does nothing new.
-- =====================================================================

-- 1. Buyers identified by email (the common case).
insert into public.customers (name, email, phone, address, user_id, source, created_at, updated_at)
select distinct on (lower(o.email))
  nullif(trim(o.full_name), ''),
  lower(trim(o.email)),
  nullif(trim(o.phone), ''),
  nullif(trim(o.address), ''),
  o.user_id,
  'checkout',
  timezone('utc', now()),
  timezone('utc', now())
from public.orders o
where o.email is not null and trim(o.email) <> ''
  and not exists (
    select 1 from public.customers c where lower(c.email) = lower(trim(o.email))
  )
order by lower(o.email), o.created_at desc
on conflict do nothing;

-- 2. Buyers with a phone but no email (can't dedupe on the unique email index,
--    so guard explicitly on phone).
insert into public.customers (name, email, phone, address, user_id, source, created_at, updated_at)
select distinct on (trim(o.phone))
  nullif(trim(o.full_name), ''),
  null,
  nullif(trim(o.phone), ''),
  nullif(trim(o.address), ''),
  o.user_id,
  'checkout',
  timezone('utc', now()),
  timezone('utc', now())
from public.orders o
where (o.email is null or trim(o.email) = '')
  and o.phone is not null and trim(o.phone) <> ''
  and not exists (
    select 1 from public.customers c where c.phone = trim(o.phone)
  )
order by trim(o.phone), o.created_at desc;

-- 3. Link a website login onto existing customer rows that are missing one,
--    where an order with the same email carries a user_id.
update public.customers c
set user_id = o.user_id, updated_at = timezone('utc', now())
from public.orders o
where c.user_id is null
  and o.user_id is not null
  and c.email is not null
  and lower(c.email) = lower(trim(o.email));

-- How many customers now exist:
--   select count(*) from public.customers;
