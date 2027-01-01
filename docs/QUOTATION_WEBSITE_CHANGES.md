# Quotation system — website work

**Repo: `rigbuilders-site`. This is the server and web-admin half.**

Rationale lives in `docs/QUOTATION_AUTOMATION_DESIGN.md`; the full
specification in `docs/QUOTATION_SYSTEM_BLUEPRINT.md`. This document is the
work list for this repo only. The Android app's half is
`docs/QUOTATION_APP_CHANGES.md` — it renders, it decides nothing, and it
depends on the endpoints below existing first.

**Prerequisite: deploy.** The quotation PDF fix, the catalogue-match fix, the
email webhook fix and the WhatsApp New chat feature are all written and
undeployed. Quotations currently fail in production, so nothing past Phase 0
is testable until that ships.

---

## Phase 0 — capture fixes

Hours of work, and they remove a day of back-and-forth on the next deal. Do
these first, independently of everything else.

### 0.1 Budget bands get explicit bounds

`lib/chatbot/guided-menu.ts:125-127` offers three bands as **labels only**, so
the band has to be re-derived by parsing its own text later. Give each band
numeric bounds:

```ts
{ id, label, minBudget, maxBudget }   // maxBudget null for the open top band
```

New bands (owner's): ₹50k–1L, ₹1–1.25L, ₹1.25–1.5L, ₹1.5–1.75L, ₹1.75–2L,
₹2L+. Six rows fits WhatsApp's ten-row list limit.

### 0.2 Fix the high-value misroute — real bug, real customer

`parseBudgetAmount()` (`lib/chatbot/high-value.ts`) returns the **highest**
figure in the text. The band "₹1 lakh to ₹2 lakh" therefore evaluates to
2,00,000 and trips `HIGH_VALUE_THRESHOLD`. On 28 Dec a customer with a
₹1.3–1.4 lakh budget was routed to the "a builder will call you" path instead
of the questionnaire.

Fix: a **menu tap must not go through text parsing at all** — use the band's
`minBudget`. Free text keeps the existing parser, where taking the top of a
range is correct ("up to 2 lakh").

Add a case to `scripts/chatbot-decision-test.ts` pinning this: the
₹1–2 lakh band must route to `questionnaire`, not `high-value`.

### 0.3 One set of bands

`guided-menu.ts` has 3 bands; `security/chatbot_build_questions.sql` seeds 5.
Same question, different buckets depending which path the customer came
through. Make the admin-editable `build_questions` list the single source and
have the guided menu read from it.

### 0.4 New capture fields

- **Name** — ask early. The Izyan conversation reached 17:54 before anyone
  asked "What's your good name??".
- **Delivery pincode** — ask *after* budget and use case, never before.
  It drives both the GST split and the delivery charge.
- **Monitor and peripherals** — "does your budget include a monitor,
  keyboard and mouse?" This changed the entire shape of the Izyan quote and
  was only discovered by asking.

---

## Phase 1 — migrations

All idempotent, in `security/`.

**`quotations`** — add `pipeline_status`, `source`, `conversation_id`,
`sourcing_request_id`, `pricing_mode`, `delivery_amount`,
`delivery_confirmed`, `sent_at`, `sent_channel`. Keep `status` as-is;
`final` continues to mean *sent*.

**`sourcing_requests`** — add `due_at`, `nudged_at`, `dispatched_at`.

**`product_aliases`** — `alias` (lowercased, unique), `product_id`,
`created_by`, `created_at`.

**`pincode_states`** — pincode or range → `state`, `is_union_territory`.
**Chandigarh 160xxx is not Punjab** — it is a separate UT, so those customers
are inter-state (IGST). Do not use a prefix rule.

**`app_settings`** — `sunday_is_working_day` (`false`), `gst_rate` (`0.18`),
`work_day_start` (`09:00`), `work_day_end` (`18:00`),
`sourcing_sla_hours` (`5`).

**Commit the pricing SQL.** `compute_selling_price` and
`category_margin_rules` exist only in the Supabase database, created by hand,
with no copy in version control. Add both to `security/`.

---

## Phase 2 — plumbing

### 2.1 Chatbot quotes must become quotation rows

`lib/chatbot/quotation-flow.ts` renders a PDF, uploads it to `chatbot-media`
and appends a message — it never writes a `quotations` row. So no WhatsApp or
website quote has a number, a customer link, an expiry or a record.

Extend `POST /api/admin/quotations` (the only path that creates a row). Do not
fork it. Set `source='chatbot'` and `conversation_id`.

**This is the backbone.** Everything else in the pipeline assumes a quotation
exists as a row.

### 2.2 Unify customer dedupe

The finalize path in `app/api/admin/quotations/route.ts` dedupes by email
only, and the unique index is `lower(email) where email is not null`. A
phone-only customer gets a new `customers` row on every send.
`app/api/admin/customers` POST already dedupes email **then** phone — make
that the shared behaviour.

### 2.3 One pricing implementation

Add `POST /api/admin/pricing/preview` — `{ cost, category }[]` → selling
prices, computed server-side through `rpc("compute_selling_price")`.

Delete the two hand-written `computeSp` replicas
(`app/admin/quotations/page.tsx`, `app/admin/ops/create/page.tsx`) and call
the endpoint. Three implementations of one pricing rule is how a screen ends
up quoting a number the PDF disagrees with.

Rounding is **49/99 only**, with a ceil first:

```
r = ceil(raw); base = floor(r/100)*100
SP = (r <= base+49) ? base+49 : base+99
```

### 2.4 Audit `listing_created`

Drafts carry the **string** `"false"`, which is truthy in JavaScript. Search
for `if (p.listing_created)` and similar.

---

## Phase 3 — API routes

Specified in `QUOTATION_SYSTEM_BLUEPRINT.md` §4. All under `/api/admin/*`,
all `requireAdmin`, all returning shapes the app can render without
recomputing anything.

Sourcing: list, detail, `dispatch`, `reparse`, `lines/:id/resolve`,
`to-quotation`.
Quotations: `approve`, `request-changes`, `send`.

`send` is the only path that delivers to a customer. It refuses unless
approved; refuses a build quote with `delivery_confirmed` false; checks
`getReplyWindow()` and uses a template outside 24h; writes `sent_at`,
`pipeline_status='sent'`, `status='final'`.

---

## Phase 4 — admin screens

Build here first, where iteration is fastest; the app mirrors them later.

1. **Sourcing inbox** — open requests, SLA countdown, overdue first.
2. **Reply review** — raw distributor message beside parsed lines. Per line:
   matched product, cost, GST treatment, confidence. Actions: map to product
   (writes an alias), create draft product, mark manual, edit cost.
3. **Quotation editor** — lines, pricing mode, delivery, GST location with
   override, expiry, customer.
4. **Send** — channel, window state, template when outside 24h, exact
   message, attachment, confirm.

Screen 2 is what makes automated parsing safe enough to use. Build it before
trusting the parser.

---

## Phase 5 — scheduler and SLA

No scheduler exists; `vercel.json` has only a `buildCommand`. **Vercel's Hobby
plan caps cron at once per day**, which covers a daily brief but not this.
Use Supabase `pg_cron` + `pg_net`, or a GitHub Actions schedule — the options
and their traps are in `docs/OPS_ASSISTANT_HANDOFF.md` §5. **Build one
scheduler and share it with the ops assistant**, don't build two.

Make the route idempotent and self-describing: it computes what is due now,
so it is safe to call twice, at irregular intervals, or by hand. Then the
trigger is swappable. Every 30 minutes is ample for a 5-working-hour SLA.

5 working hours, 09:00–18:00, Sunday excluded unless the setting is on.
Business-hours arithmetic: opened 16:00 is due 12:00 next working day. Read
the setting at evaluation time.

---

## Don't break

- Never write `products.price` or `configurator_name` — trigger-derived.
  Write `distributor_price`; rename via `breadcrumb_name` or `nickname`.
- `min_margin` is a floor applied with `GREATEST`, never additive — and it
  represents **per-item delivery if bought alone**, not profit. Assembled
  builds use `percent_only` plus one delivery line; separately shipped parts
  use `include_base`.
- `gst_inclusive` must be **true** for quotes built from distributor costs.
  False makes `quotation-pdf.ts:283` multiply by 1.18 and charge tax on a
  price that already contains it.
- Issued quotations snapshot their prices in `data`. Keep that.
- `npx tsc --noEmit` before claiming anything works;
  `npx tsx scripts/chatbot-decision-test.ts` if routing changes.
