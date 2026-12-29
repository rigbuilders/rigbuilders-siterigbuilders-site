# Quotation automation — design

**Status: design only, no code yet.**
Written from the first real end-to-end sale (Izyan, 28–29 Dec), where every
step after the enquiry was done by hand.

---

## 1. What that conversation actually told us

The bot captured the lead and a human took it from there. That part worked.
What it cost:

| Time | Event |
|---|---|
| 28 Dec 17:09 | Customer picks "₹1 lakh to ₹2 lakh"; bot hands off |
| 29 Dec 11:33 | First human reply, asking for details |
| 29 Dec 11:35 | Customer answers: 1.3–1.4 lakh, gaming + studies, white |
| 29 Dec 13:05 | Customer: "Any update?" |
| 29 Dec 18:28 | Quotation sent |

**Seven hours from a complete requirement to a quotation, with the customer
chasing in the middle.** For a ₹1.3 lakh purchase that gap is where deals are
lost. Time-to-quote is the metric this project exists to reduce — not
headcount, not elegance.

Between 11:35 and 18:28, by hand: phone calls to the distributor, waiting for
a reply, transcribing parts and prices, filling the quotation builder,
creating the customer record, generating the PDF, sending it.

---

## 2. Two bugs this surfaced — fix before anything else

### 2.1 A ₹1.3 lakh customer got the ₹2 lakh+ treatment

The menu band is `"₹1 lakh to ₹2 lakh"` (`guided-menu.ts:126`).
`parseBudgetAmount` (`high-value.ts`) returns the **highest** figure it finds,
so that band evaluates to 2,00,000, hits `HIGH_VALUE_THRESHOLD`, and triggers
the "a builder will call you" path. The customer's real budget was 1.3–1.4
lakh — squarely questionnaire territory.

Taking the top of a range is right for free text ("above 2 lakh", "up to 2
lakh") and wrong for a band label, where the top is just the edge of a bucket.

**Fix:** menu taps must not go through text parsing at all. Each band option
should carry an explicit numeric value — `{ id, label, minBudget, maxBudget }`
— and the high-value test should use the band's **lower** bound. A customer
who might spend 1 lakh is not a ₹2 lakh lead. Free text keeps the existing
parser.

### 2.2 Two different budget scales

The guided menu offers 3 bands (`guided-menu.ts`); the questionnaire offers 5
(`security/chatbot_build_questions.sql`). Same question, different buckets,
depending which path the customer came through. Unify them — and make the
questionnaire's admin-editable list the single source, since it's the one that
can be changed without a deploy.

### 2.3 New bands (owner's request)

`₹50k–₹1L`, `₹1–1.25L`, `₹1.25–1.5L`, `₹1.5–1.75L`, `₹1.75–2L`, `₹2L+`

WhatsApp allows max 10 list rows, so six fits. Note the ₹1.75–2L band will
still trip a top-of-range reading of the threshold — which is exactly why
2.1's fix (explicit bounds, test the lower one) is a prerequisite, not a
nice-to-have.

### 2.4 Capture name, and address with pincode

The human had to ask "What's your good name??" at 17:54, nearly a day in. Add
to the questionnaire:

- **Name** — ask early; it personalises everything after it.
- **Delivery address with pincode** — ask **after** the budget and use case,
  not before. Asking for an address before a customer knows whether they want
  to buy from you reads as intrusive and loses people. Pincode alone may be
  enough at quotation stage, with the full address collected at order.

---

## 3. The target flow

What should happen between "requirement captured" and "quotation sent".

```
  Requirement captured (questionnaire complete)
        │
        ▼
  [1] Sourcing request opened, parts list derived
        │
        ▼
  [2] Template message auto-sent to Distributor + Approver
        │
        ├── no reply within 5 working hours ──► [3] Nudge the approver
        ▼
  [4] Distributor replies → categorise → parse parts & prices
        │
        ├── unparseable / ambiguous ──────────► show raw message, human fixes
        ▼
  [5] Match parts against catalogue
        │
        ├── unknown part ──────────────────────► [6] staging: add temp/permanent
        ├── known part, price changed ─────────► [7] propose price update
        ▼
  [8] Draft quotation built, saved
        │
        ▼
  [9] Approver reviews in a dedicated screen, edits, confirms
        │
        ▼
  [10] Sent to customer (free-form if inside 24h, else template)
```

### What already exists

Far more than it looks. **Do not rebuild these.**

| Step | Exists today |
|---|---|
| 1 | `openSourcingRequest()`, `sourcing_requests` table with the full status machine (`awaiting_distributor` → `needs_brand` → `awaiting_approval` → `approved` \| `revision_requested` → `closed`) |
| 2 | `quote-routing.ts` alerts both numbers via Telegram; `QUOTE_ALERT_TEMPLATE` scaffolding for WhatsApp; `whatsapp-outbound.ts` can now send approved templates |
| 4 | `internal-inbound.ts` intercepts distributor/approver messages *before* the customer pipeline; `parseDistributorReply()`, `itemsMissingBrand()`, `brandRequestMessage()` |
| 5 | `product-knowledge.ts` catalogue matching; `checkAgainstBrief()` |
| 8 | `quotation-flow.ts`, `quotation-pdf.ts` |
| 9 | `requestApproval()`, `parseApproval()` — Telegram "Send" / "give the updated quotation" |
| 10 | `reply-window.ts`, `agent-reply.ts`, template send |

### What is genuinely new

Steps **3** (SLA timer), **6** (unknown-part staging), **7** (price updates),
and a real **review UI** for step 9 instead of a Telegram one-word reply.

---

## 4. The decisions that matter

### 4.1 "Can the AI understand slang?" — yes, with a hard caveat

Distributor messages are the worst input in the whole system: terse,
abbreviated, Hinglish, inconsistent. `"4060ti 8gb 32.5"`, `"rx 6600 nahi hai"`,
`"5060 @ 24800 + gst"`. A current model handles most of this, including
Hinglish, better than a regex ever will.

It will not be right every time, and **a misparsed price becomes a wrong
quotation to a paying customer.** So the design rule is:

> Never guess a price. Where parsing is incomplete or confidence is low, show
> the distributor's raw message next to the parsed table and let the human
> correct it.

That means the review screen (step 9) is not an optional convenience — it is
the thing that makes automated parsing safe enough to use at all. Build it
before trusting the parser.

Also required: a **confidence signal**, not just a result. "I read 4 of 5
lines" must be visible. Silent partial success is the dangerous failure.

### 4.2 Unknown parts

**Publishing is out of scope.** Whether a product goes live on the website is
controlled by a separate application the owner runs. This pipeline's only job
is to insert a **draft row** — `listing_status = 'draft'`,
`listing_created = 'false'`, the `nickname`, and `distributor_price` — and let
the trigger derive the price. Nothing here decides visibility, and no staging
table is needed; drafts are already invisible to the website and chatbot
(§7).

**Temporary** — a one-off line (`manual: true`, `productId: null`, typed
price) that lives only inside the quotation. Nothing is written to `products`.

**Permanent** — a draft product row as above, which the other application may
later publish.

**The alias table is still worth building**, and is separate from `nickname`.
A nickname is what a draft product is called; an alias maps distributor
shorthand onto an **existing** catalogue product. Navkar writes `4060ti`; the
catalogue says `NVIDIA GeForce RTX 4060 Ti 8GB`. An aliases table
(`alias → product_id`, learned each time a human resolves one in the review
screen) makes matching measurably better over time and costs almost nothing.
Without it, every parse starts from zero forever.

### 4.3 Pricing — write cost, let the database derive the rest

**The one input you ever write is `products.distributor_price` (cost).**
Everything else is derived.

```
SP = cost + GREATEST(margin_pct × cost, min_margin)
     then rounded UP to end in 49, 99 or 149
```

Rounding: `base = floor(raw / 100) × 100`; use `base+49` if it covers `raw`,
else `base+99`, else `base+149`.

`margin_pct` resolves in order: `category_margin_rules.margin_pct` for that
category → `app_settings.default_margin_pct` (currently `0.05`) → `0.05`.

**`min_margin` is a floor, not an addition.** The markup is
`max(percent × cost, min_margin)` — whichever is larger, never both. Getting
this wrong inflates every price in the catalogue, so any client-side replica
of this formula must be reviewed against the SQL.

**What `min_margin` actually represents — this decides when to apply it.**
It is not a minimum profit. It is the **delivery cost of that product if
bought on its own**. That makes the pricing mode a consequence of what is
being sold, not a free choice:

| Sale | Mode | Why |
|---|---|---|
| A complete assembled build | **Percent only** (floor excluded) | One box ships, not fifteen. Per-item delivery would be charged for shipping that never happens. Delivery is then a **single line**, priced by destination. |
| Individual parts, shipped separately | **Include base margin** | Each item really does incur its own delivery. |

So an automated pipeline can set this itself: a build quotation uses percent
only plus one delivery line; a parts quotation includes the floor. It should
still be shown in the review screen, because a mixed order (a build plus a
spare part posted separately) is a real case that neither rule covers
cleanly.

**Delivery therefore has to be confirmed before a build quote can be
finalised**, since the amount varies with destination. This is the second
reason the Phase 0 address capture matters — the first being the GST split
(§6.0). One question answers both.

Note also that the admin builder's replica rounds to **49/99 only**, where the
SQL function uses 49/99/149. In practice the 149 tier only fires on a
fractional `raw`, so the two rarely disagree — but "rarely" is not "never",
and it is one more reason the formula should have a single canonical
implementation (§7.1).

Worked example: cost ₹10,000, GPU with `margin_pct` 5% and `min_margin`
₹1,500 → markup = max(500, 1500) = 1500 → raw 11,500 → **₹11,549**.

Hard rules:

- **Never write `products.price`.** A `BEFORE` trigger recomputes it whenever
  `distributor_price`, a `category_margin_rules` row, or the default percent
  changes.
- **Never write `configurator_name`.** It is mirrored from `breadcrumb_name`
  by a trigger. To rename, change `breadcrumb_name` (listed products) or
  `nickname` (drafts).
- Keep the 49/99/149 rounding intact anywhere the formula is replicated
  client-side, or the app will quote a different number than the PDF.

One observation on the rounding: for an integer `raw`, `raw − base` is always
0–99, so `base+99` always covers it and the `base+149` branch can only fire on
a **fractional** `raw` — which percentage margins do produce (5% of ₹10,001 is
₹500.05). Harmless, but worth knowing it isn't dead code.

**The danger this creates for automation.** Because the trigger recomputes
retail from cost, writing a distributor's one-off deal price into
`distributor_price` silently reprices that product **on the public website**.
A keen price for a single build is not a new standing price. So price changes
must be *proposed* in the review screen and applied deliberately — see §6 Q2
and Q4, which are open.

### 4.4 The 5-working-hour timer needs a scheduler that doesn't exist

`vercel.json` has no `crons`. Same gap as the ops assistant
(`docs/OPS_ASSISTANT_HANDOFF.md` §5) — **build it once and share it.**

Working hours are 9am–6pm, so the timer is business-hours arithmetic, not
elapsed time: a request opened at 4pm is due at 12pm the next day, not 9pm the
same evening.

**Sunday is a setting, default off** (not a working day). Put it in
`app_settings` so it can be toggled without a deploy, and read it at
evaluation time rather than caching it — the owner will flip it during a busy
week and expect the change to take effect immediately.

### 4.5 Sending the finished quotation

Covered by existing pieces. Inside the 24-hour window, send normally with the
PDF. Outside it, a template is required — and to attach the PDF the template
needs a **Document header**, which means a new template, re-approval, and a
change to `sendWhatsAppTemplate()` (it currently sends body parameters only).

Simpler alternative worth considering: a text template that invites a reply,
then send the PDF free-form once they answer. One Utility send, no media
header, works today.

### 4.6 Where it lives

The owner wants this in the apps. Follow the same rule as the ops assistant:
**compute on the server, render in each client.** The review screen is the one
piece that genuinely needs good UI — a table of parts, prices, margins, with
inline editing and an obvious Confirm. Build it in the web admin first, where
iteration is fastest, then mirror it in the Android app against the same
endpoints.

---

## 5. Phasing, ordered by time-to-quote saved

**Phase 0 — the small fixes.** Budget bands with explicit bounds, the
lower-bound high-value test, name and pincode capture. Hours of work, removes
an entire day of back-and-forth from the next deal.

**Phase 1 — auto-dispatch to the distributor.** Step 2, using the template
send that now exists. Today the owner phones. This alone moves the clock.

**Phase 2 — the review screen.** Steps 8 and 9 with real UI. Even with parsing
done by hand, a screen that turns a parts list into a saved draft quotation
beats the current manual builder.

**Phase 3 — parsing and matching.** Steps 4 and 5 feeding the Phase 2 screen.
Safe only because the screen exists.

**Phase 4 — staging, aliases, price proposals.** Steps 6 and 7.

**Phase 5 — the SLA timer.** Step 3, once the shared scheduler exists.

Phases 1 and 2 capture most of the seven hours. Phases 3–5 are refinement.

**Prerequisite:** quotation PDF generation is currently **broken in
production** — customers get an apology instead of a quote. Nothing in Phase 2
onwards is meaningful until that is fixed.

---

## 5a. Confirmations are UI, not chat commands

Every approval step — the parsed parts table, a new product, a price change,
the finished draft — is **a screen with options to select or edit**, not a
Telegram word. The existing "Send" / "give the updated quotation" replies stay
as a fallback for when the owner is away from a screen, but they are not the
primary path.

This follows from §4.1: the review screen is what makes automated parsing safe
enough to use. A one-word approval of a parts list nobody can see is not a
review.

Each confirmation screen should show, at minimum: what the system read, what
it is proposing, what it could not resolve, and an obvious way to change any
line before confirming.

---

## 6. Still open — ask the owner

**Answered:** margin rule (§4.3), Sunday as a default-off setting (§4.4),
confirmations as UI (§5a), and:

- **No deal prices exist.** A catalogue product always carries its standing
  `distributor_price`. One-off prices apply only to items that are *not* going
  into the catalogue, and they live inside that quotation alone. This removes
  the storefront-repricing hazard described in §4.3 for the common case.
- **Editing a price in the review screen = a special price for this customer
  only.** It never writes back to `products`. Updating a catalogue cost is a
  separate, deliberate action.
- **Every category has its own base margin** set in the database. Nothing
  relies on the 5% default in practice.
- **The quotation total is rounded too**, not just the individual lines.
- **The questionnaire must ask whether the budget covers a monitor and
  peripherals.**
- **The quotation's expiry date is asked during confirmation**, not defaulted
  silently. (`validUntil` already exists in `QuotationOptions`.)

All answered. Two carry implementation hazards, recorded below.

### 6.0 Deriving the GST split from the pincode

`gst_location` (`punjab` | `outside`) is to be set automatically from the
delivery pincode captured in Phase 0.

**Do not do this with a prefix guess.** Two reasons:

1. **Chandigarh (160xxx) is not Punjab for GST.** It is a separate Union
   Territory. A customer there is an inter-state supply — IGST, not
   CGST+SGST — and given where the business sits, Chandigarh customers will
   be common. A naive "starts with 16 → Punjab" rule gets the tax wrong on a
   real invoice.
2. Punjab's ranges are not a clean contiguous block, and neighbouring
   Haryana and Himachal share the leading digit.

So: use a **verified pincode→state table** held in the database, not a
hardcoded prefix rule, and treat anything unmatched as `outside` (the safer
default, since IGST on an intra-state sale is a correctable billing error
rather than an under-collection).

And always **show the derived state in the confirmation screen with an
override**. Derive, display, allow correction — never silently decide a tax
treatment.

### 6.1 GST — resolved, with a hazard attached

**Distributor prices are GST-inclusive unless a line says otherwise.** So:

- Default: the number Navkar writes **is** the cost. Write it straight to
  `distributor_price`.
- Exception: a line marked `+ gst`, `plus gst`, `gst extra`, `excl gst` or
  similar means GST must be added before it becomes cost.
- The parser must flag which rule it applied **per line**, and the review
  screen must show it. This is the single most expensive misread in the
  pipeline — 18% on every affected part, in whichever direction it goes wrong.
- The GST rate needs to be a setting, not a literal, even if it is 18% today.

**The hazard.** Because `distributor_price` is GST-inclusive, the derived
selling price is GST-inclusive too. `quotation-pdf.ts:283` does:

```ts
const lineTotalAllIn = gst?.inclusive ? faceTotal : faceTotal * 1.18;
const taxable = lineTotalAllIn / 1.18;
```

So with `gst_inclusive = true` it correctly **backs the tax out** of the
price. With `gst_inclusive = false` it **multiplies by 1.18** — charging GST
on a price that already contains it, an 18% overcharge to the customer, one
boolean away.

Given costs are inclusive, **`gst_inclusive` should effectively always be
true** for quotes built from distributor prices. Anything that creates a
quotation automatically must set it deliberately rather than inheriting a
default, and the review screen should show which way it is set. Worth checking
the existing admin builder's default while implementing.

---

---

## 7. The quotation system as actually built

Answers from the session that wrote it, December 2026. Verify against the code
before relying on any of it.

**Drafts** live in `products`, not a separate table: `listing_status = 'draft'`
plus `listing_created = 'false'` — note that is the **string** `"false"`, not a
boolean, which is truthy in JavaScript and will bite anyone who writes
`if (p.listing_created)`. Created by `app/api/admin/quick-product/route.ts`,
which writes only `distributor_price` and lets the trigger derive `price`.
Customer-facing visibility is gated in `product-knowledge.ts` by
`listing_status = 'published' AND listing_created = 'true'`, so drafts are
invisible to the website and chatbot and appear only in admin pickers.

**Quotation lines are snapshotted, not live.** The whole line tree lives in
`quotations.data` as jsonb (`{ cats, showGst, deliveryMode }`), each part
carrying the `price` it had at save time. The PDF route and the dashboard both
read from `data.cats`. A later `distributor_price` change therefore cannot
alter an issued quote — which is the behaviour we want (§6 Q3, resolved).

**One-off lines** are `{ manual: true, productId: null, price: <typed> }`.
Ticking "save to catalogue" routes through quick-product and creates a draft
product instead.

**Numbering** is `generateQuotationNo()` → `nextCounter("rb_qo")` → the
`next_counter_value` RPC from `security/atomic_counters.sql`, a single
`INSERT … ON CONFLICT DO UPDATE … RETURNING`, so it is concurrency-safe.
Assigned once on first finalize and retained thereafter.

**Status is only `draft` and `final`**, with no enforced transitions. In
practice the owner saves `final` **after the quotation has been sent to the
customer**, so `final` already means "sent" rather than "approved". The
pipeline should preserve that meaning: approval happens in the review screen,
`final` is written once delivery to the customer succeeds. Anything else the
design needs (accepted, expired) is new work.

**GST is stored on the row**: `gst_location` (`punjab` | `outside`),
`gst_inclusive`, and `data.showGst`. `quotation-pdf.ts` is a pure renderer
that receives them; render time never decides. The pincode captured in Phase 0
can set `gst_location` automatically.

### 7.1 Three problems this pipeline must solve

**Chatbot quotes don't exist as quotations.** `quotation-flow.ts` renders a
PDF, uploads it to `chatbot-media` and appends a message — it never writes a
`quotations` row. So every WhatsApp and website quote has no quotation number,
no customer link, no expiry, no record. **Unifying the chatbot quote path with
the `quotations` table is the backbone of this project**, not a side task.
Extend `POST /api/admin/quotations` (the only path that creates a row); do not
fork it.

**Phone-only customers duplicate.** The quotation finalize path dedupes by
email only (`ilike`), and the unique index is
`lower(email) where email is not null`. A WhatsApp customer with a phone and
no email gets a **new `customers` row on every finalize**. Izyan was exactly
this customer. `app/api/admin/customers` POST already dedupes email *then*
phone — unify on that behaviour before the pipeline starts creating customers
automatically.

**The pricing formula is not in version control.** `compute_selling_price` and
`category_margin_rules` exist only in the Supabase database, created by hand.
The repo holds **two hand-written replicas** of the formula, both called
`computeSp` (`app/admin/quotations/page.tsx`,
`app/admin/ops/create/page.tsx`), fed by `GET /api/admin/pricing-config`.

That is three implementations of the same rounding rule and no canonical copy.
Before adding a fourth:

1. Commit the SQL function and the `category_margin_rules` definition to
   `security/` so the repo records what the database is supposed to contain.
2. Replace the replicas with one shared module, or better a thin
   `rpc("compute_selling_price", { cost, category })` wrapper, so TypeScript
   and SQL cannot disagree about 49/99/149.

Until then any price previewed in a new screen may differ from the price the
PDF prints, and the difference will be found by a customer.

### 7.2 Open question on line traceability

Answer 2 says there is no `product_id` on quote lines; answer 3 says a manual
line sets `productId: null`, which implies catalogue lines carry one. If they
do, traceability already exists and lines simply need it populated
consistently. **Confirm before designing around either.** Keep the snapshot
price regardless — an informational `productId` alongside a frozen price gives
both immutability and the ability to ask "what did we quote this part at last
month".

---

*Written December 2026, from the Izyan conversation. The measure of success is
the gap between "requirement complete" and "quotation sent".*
