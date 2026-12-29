# Quotation system — build blueprint

**What to build.** `docs/QUOTATION_AUTOMATION_DESIGN.md` holds the reasoning,
the evidence and the decisions. This document is the buildable specification:
data, API, states, screens, rules.

**The governing principle: the server owns every decision; clients only
render.** The same pipeline serves the web admin and the Android app. Any rule
implemented twice — pricing, GST, the reply window, what counts as approved —
will eventually disagree, and the disagreement surfaces as two devices showing
a customer different numbers.

---

## 1. What this replaces

Today a quotation requires: phoning the distributor, waiting, transcribing
parts and prices by hand, filling the builder, creating the customer,
generating the PDF, sending it. Seven hours for the Izyan build, with the
customer chasing in the middle.

The target is: requirement captured → distributor asked automatically →
reply parsed → human reviews one screen → quotation sent.

---

## 2. Data model

### 2.1 Changes to existing tables

**`quotations`** — today only `draft` | `final`, with the line tree snapshotted
in `data` jsonb. Keep the snapshot. Add:

| Column | Purpose |
|---|---|
| `pipeline_status` | the real state machine (§3). `status` stays as-is for backward compatibility |
| `source` | `admin` \| `chatbot` — where it originated |
| `conversation_id` | FK to `chatbot_conversations`, nullable. **The link that doesn't exist today** |
| `sourcing_request_id` | FK to `sourcing_requests`, nullable |
| `pricing_mode` | `percent_only` \| `include_base` (§5.2) |
| `delivery_amount`, `delivery_confirmed` | a build quote cannot be sent until confirmed |
| `sent_at`, `sent_channel` | when and how it reached the customer |

Each line in `data.cats` must carry `productId` (null for manual lines) so a
quote can be traced back to catalogue items. The snapshot price stays
authoritative; `productId` is informational only.

**`sourcing_requests`** — add `due_at` (business-hours deadline, §5.4),
`nudged_at`, `dispatched_at`.

**`customers`** — unify dedupe on **email, then phone**, matching
`/api/admin/customers`. The quotation finalize path currently dedupes by email
only, so phone-only customers duplicate on every send. Izyan is one.

### 2.2 New tables

**`product_aliases`** — `alias` (lowercased, unique), `product_id`,
`created_by`, `created_at`. Written every time a human resolves a distributor
shorthand in the review screen. This is what makes matching improve with use
instead of starting from zero forever.

**`pincode_states`** — `pincode` or range → `state`, `is_union_territory`.
Used to derive the GST split. **Chandigarh (160xxx) is not Punjab** — see
§5.3.

**`app_settings` keys** — `sunday_is_working_day` (default `false`),
`gst_rate` (default `0.18`), `work_day_start` (`09:00`), `work_day_end`
(`18:00`), `sourcing_sla_hours` (`5`).

---

## 3. State machine

```
QUOTATION
  draft ──► awaiting_approval ──► approved ──► sent ──► accepted
                   │                              │
                   └──► changes_requested         └──► expired
```

- `draft` — being assembled, by a human or the pipeline
- `awaiting_approval` — complete, waiting on the approver's review screen
- `changes_requested` — sent back with notes; returns to `draft`
- `approved` — signed off, not yet delivered
- `sent` — reached the customer. **Writes `status = 'final'`**, preserving the
  existing meaning (final = sent, not = approved)
- `accepted` / `expired` — terminal

```
SOURCING  (existing statuses, unchanged)
  awaiting_distributor ──► needs_brand ──► awaiting_approval
        │                                        │
        └──► (SLA breach: nudge, stay)           ├──► approved
                                                 └──► revision_requested
```

A quotation may be created without sourcing (everything already in the
catalogue). Sourcing is a branch, not a prerequisite.

---

## 4. API surface

Every route under `/api/admin/*`, bearer-authenticated with the Supabase
access token via `requireAdmin` — the same token the app already holds. No new
auth path.

**Sourcing**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/admin/sourcing?status=` | list, with SLA countdown per row |
| GET | `/api/admin/sourcing/:id` | request, raw distributor reply, parsed lines, match state |
| POST | `/api/admin/sourcing/:id/dispatch` | send the request template to distributor + approver |
| POST | `/api/admin/sourcing/:id/reparse` | re-run parsing after an edit |
| POST | `/api/admin/sourcing/:id/lines/:lineId/resolve` | map to a product, create an alias, create a draft product, or mark manual |
| POST | `/api/admin/sourcing/:id/to-quotation` | build a draft quotation from resolved lines |

**Quotations**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/admin/quotations` | list + filters |
| POST | `/api/admin/quotations` | create/update (**exists — extend, don't fork**) |
| POST | `/api/admin/quotations/:id/approve` | → `approved` |
| POST | `/api/admin/quotations/:id/request-changes` | → `changes_requested`, with notes |
| POST | `/api/admin/quotations/:id/send` | deliver, then → `sent` + `status='final'` |
| GET | `/api/admin/quotations/:id/pdf` | exists |

**Pricing — the drift fix**

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/admin/pricing/preview` | `{ cost, category }[]` → selling prices, computed **server-side via `rpc("compute_selling_price")`** |

Clients must never compute a price. Delete the two hand-written `computeSp`
replicas (`app/admin/quotations/page.tsx`, `app/admin/ops/create/page.tsx`)
and call this instead. See §5.1.

**`POST /api/admin/quotations/:id/send`** is the only path that delivers to a
customer. It must:

1. Refuse unless `pipeline_status = 'approved'`
2. Refuse a build quote when `delivery_confirmed` is false
3. Check `getReplyWindow()` — free-form inside 24h, approved template outside
4. Attach the PDF
5. Write `sent_at`, `sent_channel`, `pipeline_status='sent'`, `status='final'`
6. Create or match the customer (email, then phone)

---

## 5. Rules the server owns

### 5.1 Pricing

```
markup = max(margin_pct × cost, min_margin)      // GREATEST, never additive
SP     = round_to_49_or_99(cost + markup)
```

`cost` is `products.distributor_price`, **GST-inclusive** unless the
distributor's line said otherwise. `margin_pct` resolves
`category_margin_rules` → `app_settings.default_margin_pct` → `0.05`.

Rounding is **49 or 99 only**. The 149 tier is removed, and the way to remove
it without leaving a gap is to **ceil to whole rupees first**:

```
r    = ceil(raw)                 // kills the fractional case
base = floor(r / 100) * 100
SP   = (r <= base + 49) ? base + 49 : base + 99
```

Why the ceil matters: for an integer `r`, `r − base` is always 0–99, so
`base+99` always covers it and no third tier can ever be needed. The old 149
tier existed only to catch fractional values — a percentage margin produces
them (5% of ₹10,001 is ₹500.05) — and `base+149` is simply the next hundred's
49. Ceiling first removes the case rather than handling it, so there is no
path that silently rounds **down** below cost+markup.

Never write `products.price` or `configurator_name` — both are
trigger-derived. Write `distributor_price`; rename via `breadcrumb_name`
(listed) or `nickname` (drafts).

**Commit the SQL.** `compute_selling_price` and `category_margin_rules` exist
only in the Supabase database. Add them to `security/` so the repo records
what the database should contain, then make `/api/admin/pricing/preview` call
the function rather than reimplementing it.

### 5.2 Pricing mode is derived, not chosen

`min_margin` is the **per-item delivery cost if that product were bought
alone**, not a profit floor.

- **Assembled build** → `percent_only`, plus one delivery line by destination
- **Individual parts shipped separately** → `include_base`

The pipeline sets this; the review screen displays it with an override,
because a mixed order (build plus a separately posted spare) fits neither.

### 5.3 GST

- Distributor prices are **GST-inclusive unless a line says otherwise**
  (`+ gst`, `plus gst`, `gst extra`, `excl gst`). The parser records which
  rule it applied **per line**, and the review screen shows it.
- `gst_inclusive` must be **true** for quotes built from distributor costs.
  With it false, `quotation-pdf.ts:283` multiplies by 1.18 and charges tax on
  a price that already contains it — an 18% overcharge, one boolean away.
- `gst_location` is derived from the delivery pincode via `pincode_states`.
  **Unmatched defaults to `outside`.** Always shown with an override; never
  decided silently.

### 5.4 The SLA timer

5 working hours, 09:00–18:00, Sunday excluded unless
`app_settings.sunday_is_working_day` is on. Business-hours arithmetic, not
elapsed time: opened 16:00 is due 12:00 next working day. Read the setting at
evaluation time so toggling it takes effect immediately.

Needs a scheduler. **None exists** — `vercel.json` has no `crons`. Build it
once and share it with the ops assistant
(`docs/OPS_ASSISTANT_HANDOFF.md` §5).

### 5.5 Parsing distributor replies

Never guess a price. Where parsing is incomplete or confidence is low, show
the raw message beside the parsed table and let the human fix it. Report
coverage ("read 4 of 5 lines") — silent partial success is the dangerous
failure.

---

## 6. Screens

Identical in web and app; the app renders the same payloads.

1. **Sourcing inbox** — open requests, status, SLA countdown, overdue first.
2. **Reply review** — raw distributor message on one side, parsed lines on the
   other. Per line: matched product, cost, GST treatment, confidence. Actions:
   map to product (creates an alias), create draft product, mark manual, edit
   cost. This screen is what makes automated parsing safe enough to use —
   build it before trusting the parser.
3. **Quotation editor** — lines with cost, mode, computed SP, margin;
   delivery; GST location with override; expiry date; customer details.
4. **Send** — channel, reply-window state, template picker when outside 24h,
   the exact message, the attachment. Confirm.
5. **Quotation list** — by state, overdue and expiring surfaced.

Build 2 and 3 in the web admin first (fastest iteration), then mirror in the
app against the same endpoints.

---

## 7. Website changes required

**Capture (Phase 0 — do first, smallest, biggest effect on time-to-quote)**

- Budget bands carry explicit `minBudget` / `maxBudget`. Menu taps stop going
  through text parsing.
- High-value test uses the band's **lower** bound. Today "₹1 lakh to ₹2 lakh"
  trips the ₹2 lakh threshold, which is how a ₹1.3 lakh customer got the
  call-back path.
- Unify the budget bands: `guided-menu.ts` has 3, the questionnaire has 5. One
  list, admin-editable.
- New bands: ₹50k–1L, ₹1–1.25L, ₹1.25–1.5L, ₹1.5–1.75L, ₹1.75–2L, ₹2L+.
- Ask **name** early; ask **delivery pincode** after budget and use case —
  it drives both GST and delivery.
- Ask whether the budget **covers a monitor and peripherals**.

**Plumbing**

- `quotation-flow.ts` must persist a `quotations` row (currently it only
  renders a PDF and appends a message, so no chatbot quote has a number,
  customer or expiry). Extend `POST /api/admin/quotations`.
- Unify customer dedupe on email-then-phone.
- Replace both `computeSp` replicas with `/api/admin/pricing/preview`.
- `listing_created` is the **string** `"false"` on drafts — truthy in JS.
  Audit for `if (p.listing_created)`.

---

## 8. Phasing

| Phase | Scope | Why here |
|---|---|---|
| 0 | Capture fixes (§7) | Hours of work; removes a day of back-and-forth |
| 1 | Auto-dispatch to distributor | Replaces the phone call; starts the clock sooner |
| 2 | Review + quotation editor screens; chatbot quotes persisted | Most of the seven hours |
| 3 | Parsing and matching into those screens | Safe only because the screens exist |
| 4 | Aliases, draft products, cost updates | Compounding accuracy |
| 5 | SLA timer | Needs the shared scheduler |

**Prerequisite:** deploy the quotation PDF fix. Until then quotations fail in
production and nothing from Phase 2 onward is testable.

---

## 9. Non-negotiables

- Nothing reaches a customer without a human seeing the finished artefact.
- Never guess a price; never silently decide a tax treatment.
- One implementation of each rule, on the server.
- Reuse `quotation-flow.ts`, `sourcing.ts`, `agent-reply.ts`,
  `reply-window.ts`, `whatsapp-outbound.ts`. Two code paths deciding what to
  tell a customer will diverge, and you will find out through a wrong price.
- `npx tsc --noEmit` before claiming anything works;
  `npx tsx scripts/chatbot-decision-test.ts` if routing changes.
