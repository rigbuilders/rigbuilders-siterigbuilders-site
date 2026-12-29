# Quotation system — Android app work

**Repo: the Android console (Kotlin + Jetpack Compose).**

Rationale: `docs/QUOTATION_AUTOMATION_DESIGN.md`. Specification:
`docs/QUOTATION_SYSTEM_BLUEPRINT.md`. The server half is
`docs/QUOTATION_WEBSITE_CHANGES.md` and **must land first** — every endpoint
below is created there.

---

## 1. The rule that governs this whole module

**The app renders. It decides nothing.**

No pricing arithmetic, no GST logic, no "is the reply window open", no
"is this quote ready to send". Every one of those is a server rule, and a
second implementation in Kotlin will eventually disagree with the web admin —
at which point two devices show a customer different numbers and neither can
be trusted.

In particular, **do not port the 49/99 rounding into Kotlin.** Call
`POST /api/admin/pricing/preview`. There are already three copies of that
formula in the ecosystem and the project is actively reducing that to one.

What the app *is* responsible for: being usable one-handed, surviving a bad
signal, and never showing a stale number as if it were current.

---

## 2. Auth and networking

Identical to the rest of the app — the Supabase access token as
`Authorization: Bearer`, validated server-side by `requireAdmin`. No new auth
path, no new key.

A 401 means refresh the token and retry once. It never means sign the user
out.

---

## 3. Endpoints consumed

All under `/api/admin/*`. Shapes are defined in
`QUOTATION_SYSTEM_BLUEPRINT.md` §4; read them from the server rather than
assuming.

**Sourcing**
- `GET /sourcing?status=` — inbox list with SLA countdown per row
- `GET /sourcing/:id` — request, the distributor's raw reply, parsed lines,
  match state and confidence
- `POST /sourcing/:id/dispatch` — send the request to distributor + approver
- `POST /sourcing/:id/reparse`
- `POST /sourcing/:id/lines/:lineId/resolve` — map to product (creates an
  alias), create draft product, mark manual, or correct the cost
- `POST /sourcing/:id/to-quotation`

**Quotations**
- `GET /quotations` — list with filters
- `POST /quotations` — create/update
- `POST /quotations/:id/approve`
- `POST /quotations/:id/request-changes`
- `POST /quotations/:id/send`
- `GET /quotations/:id/pdf`

**Pricing**
- `POST /pricing/preview` — `{ cost, category }[]` → selling prices

---

## 4. Screens

Mirror the web admin; same payloads, same decisions, phone-shaped layout.

### 4.1 Sourcing inbox
Open requests by status, overdue first, with the SLA countdown the server
supplies. Do not compute the countdown locally — business-hours arithmetic
with a Sunday setting is a server rule.

### 4.2 Reply review — the important one
The distributor's **raw message** and the **parsed lines** on one screen. Per
line: matched product, cost, which GST rule was applied, and the parser's
confidence. Actions per line: map to a catalogue product, create a draft
product, mark manual, edit the cost.

Must show parse coverage ("read 4 of 5 lines"). Silent partial success is the
dangerous failure — a line quietly dropped becomes a part missing from a
quotation.

This screen is what makes automated parsing safe enough to use at all. It is
not a convenience view.

### 4.3 Quotation editor
Lines with cost, pricing mode, computed selling price and margin; delivery;
GST location with an override; expiry date; customer details.

Prices come from the server. When the user edits a cost, re-request the
preview rather than recomputing locally.

### 4.4 Send
Channel, reply-window state, template picker when outside the 24-hour window,
the exact message text, the attachment, confirm.

**Show the finished artefact before sending.** A quotation reaching the wrong
customer, or with a wrong price, cannot be recalled.

### 4.5 Quotation list
By state, with overdue and expiring surfaced.

---

## 5. Reliability

- **Optimistic UI, honest state.** Never show a quotation as sent until the
  server confirms it.
- **Idempotent writes.** Approve and send must carry a client-generated id so
  a retry after an ambiguous timeout cannot send a customer two quotations.
  The reply route already uses this pattern (`clientId`, `in_flight`) —
  follow it.
- **Cache for reading, never for deciding.** A cached price may be shown with
  its age; it must not be used to send anything. Re-fetch before any write.
- **Offline:** queue reads gracefully, but **do not queue a send**. A
  quotation that goes out three hours later when signal returns, without the
  user present, is worse than one that failed visibly.

---

## 6. Dependencies and order

Nothing here can start before the server work. Suggested sequence once it
lands:

1. Quotation list (read-only) — proves auth, shapes and navigation
2. Quotation editor, read-only — proves the price preview round-trip
3. Reply review with per-line resolve — the first writes
4. Approve / request changes
5. Send

Build 1 and 2 before anything that writes. If the read path is wrong, every
write built on it is wrong too.

---

## 7. Don't

- Don't compute prices, GST, delivery or window state locally.
- Don't write to `products` directly — all catalogue changes go through
  server endpoints, and `products.price` is trigger-derived and must never be
  written at all.
- Don't cache the Supabase service role key, or any key beyond the user's
  session token. The anon key plus a signed-in user is all the app ever needs.
- Don't put customer names, numbers or message bodies into analytics or crash
  reports.
