# Multi-carrier shipping — portal blueprint

**What to build.** A shipping portal that runs **Delhivery (default) and Blue Dart**
as two explicit sections in one admin Hub: book the AWB + label, handle
**prepaid or COD** (with a per-pincode COD serviceability check), schedule the
pickup, and track — with the rest of the app never knowing which carrier moved a
box. Delhivery is the primary/default section; Blue Dart is a separate section
chosen deliberately. No silent cheapest-wins auto-routing.

**Status: design only, no code yet.** This is the document to finalize/improve
before implementation, in the style of `docs/QUOTATION_SYSTEM_BLUEPRINT.md`.

**The governing principle: one carrier-agnostic interface; carriers are plugins.**
Every carrier-specific detail (auth, endpoint paths, field names, quirks) lives
behind a single interface. Routes and screens call the interface, never a
carrier directly. A rule implemented twice — how a rate is read, what "delivered"
means — eventually disagrees, and the disagreement shows up as two prices or two
statuses for one parcel.

---

## 1. What exists today (build on this, don't replace)

| Piece | Where | Note |
|---|---|---|
| Blue Dart client | `lib/shipping/bluedart.ts` | `isConfigured`, `getRate`, `generateWaybill`, `registerPickup`, `cancelPickup`, `track`, `getBalance`, `diagnose` — this IS the operation set the interface needs |
| Shipping routes | `app/api/shipping/*` | `rate`, `waybill`, `track`, `track-sync`, `pickup`, `pickups`, `pickup-addresses`, `balance`, `diag`, `dispatch`, `notify-awb` |
| Admin UI | `app/admin/shipping/page.tsx` + the shipment console in `ops/documents` | rates, AWB + label, pickup, addresses |
| Schema | `security/shipping_schema.sql` | `orders.carrier` (**already defaults `'bluedart'`** — multi-carrier was anticipated), `awb_number`, `label_url`, `pickup_token`, `shipping_status`; `order_events` timeline; `pickup_addresses`; `pickups` log |
| Scheduler | `pg_cron` + `pg_net` on Supabase | the tracking poll already runs on Supabase every 3h — **no Vercel cron**. The new work reuses this, and the sourcing SLA nudge should move here too. |

The Blue Dart client already carries `VERIFY` markers where account-specific
field names must be confirmed in the sandbox. Delhivery's adapter will have the
same — confirm shapes in the authenticated developer portal, adjust only the
marked lines.

---

## 2. The carrier interface (the whole point)

One TypeScript interface, implemented once per carrier, in `lib/shipping/`:

```
ShippingCarrier {
  id: 'bluedart' | 'delhivery'
  label: string
  isConfigured(): boolean
  checkServiceability(pincode, opts): Promise<Serviceability>   // Y/N for prepaid | cod | reverse
  quoteRate(req: RateRequest): Promise<RateQuote>               // estimate from the contracted rate card
  createShipment(req: ShipmentRequest): Promise<ShipmentResult> // AWB + label
  registerPickup(req: PickupRequest): Promise<PickupResult>
  cancelPickup(token): Promise<void>
  track(awb): Promise<TrackResult>                              // normalized status + raw scans
  getBalance?(): Promise<BalanceResult>                         // Blue Dart only; optional
}
```

**Normalized types** are the contract the UI and routes speak — no screen ever
branches on carrier:

- `RateRequest` — origin pincode, dest pincode, weight (kg), dims `{l,w,h,pieces}`,
  mode (surface/air), payment (prepaid/cod), declared value.
- `RateQuote` — `{ carrierId, amount, currency, estimatedDays?, serviceable, raw }`.
- `ShipmentRequest` — order ref, shipper (from `pickup_addresses`), consignee
  (from the order's shipping address), parcel, payment, COD amount.
- `ShipmentResult` — `{ carrierId, awb, labelUrl, raw }`.
- `Serviceability` — `{ serviceable, cod, prepaid, reverse }`.
- `TrackResult` — `{ awb, latest: <normalized status>, scans: [{status,date,location}], raw }`.

**Status normalization is a first-class job.** Each carrier names scans
differently; the interface maps them to ONE vocabulary the app already uses
(`orders.shipping_status`: `in_transit | out_for_delivery | delivered | rto`),
so the customer dashboard and `order_events` read the same words regardless of
carrier. The mapping table lives beside each adapter and is the first thing to
verify against real scans.

**Blue Dart** already has `getRate`/`generateWaybill`/… — Phase 1 is wrapping
those to satisfy the interface (a thin shim, no behaviour change). Blue Dart has
no public serviceability call, so its `checkServiceability` returns "unknown →
assume serviceable" and relies on a failed booking to reveal a non-serviceable
pincode (same fail-open philosophy as the reply window).

**Delhivery** maps cleanly: Calculate Shipping Cost → `quoteRate`; Pincode
Serviceability → `checkServiceability`; Package Shipment Creation → `createShipment`;
Pickup Request Creation → `registerPickup`; tracking → `track`. Auth is a single
API token (simpler than Blue Dart's JWT-per-call). Note Delhivery's pickup is
created **after** the shipment is booked — the interface already orders it that way.

---

## 3. Carrier registry + selection — Delhivery default, Blue Dart separate

A registry `lib/shipping/registry.ts` maps `carrierId → ShippingCarrier`, and
exposes `getCarrier(id)` and `configuredCarriers()`.

**Decision (owner's):** this is NOT a cheapest-wins auto-picker. Each carrier has
its **own dedicated UI section**, and the operator chooses the section:

1. **Delhivery is the default** — its section is the primary one the Shipping Hub
   opens on, and `app_settings.default_carrier = 'delhivery'`. Most shipments go
   through it.
2. **Blue Dart is a separate section**, entered deliberately (a premium/air or
   where-Delhivery-isn't-serviceable fallback). Nothing auto-routes to it.
3. **Locked** — once an order has an `awb_number`, its carrier is fixed
   (`orders.carrier`); re-print never re-books, switching means cancel + re-book
   (§5). This still holds across both sections.

So the "which carrier" logic is just: locked → else the section the operator is
in → else the default (`delhivery`). No silent cross-carrier switching. A
rate-compare view can still show both prices for reference, but booking happens
inside a carrier's own section.

---

## 4. Data model (minimal — most of it exists)

**`orders`** — keep `carrier`, `awb_number`, `label_url`, `pickup_token`,
`pickup_date`, `shipping_status`, `tracking_last_synced`, `delivered_at`. Add:
- `carrier_meta jsonb` — the raw booking/label response for that carrier (debug +
  re-print without re-calling).
- `rate_snapshot jsonb` — the quote that was accepted `{carrierId, amount, at}`, so
  "what did we pay to ship this" is answerable later.

**`pickups`** — add `carrier text` (today it's implicitly Blue Dart). The pickup
log already supports app- vs portal-booked; carrier is the third axis.

**`order_events`** — unchanged; `source` widens to `'delhivery'` alongside
`'bluedart'`/`'admin'`/`'system'`.

**`app_settings`** — `default_carrier` (**`'delhivery'`** — the Hub opens on its
section). No auto-select setting: carrier is chosen by which section the operator
is in, not computed.

**COD fields** live on the order already (`payment_mode`, COD amount). The
shipment carries a `payment: 'prepaid' | 'cod'` and `cod_amount`, both derived
from the order and shown/confirmed before booking (§5).

No new top-level shipment table — a parcel is still one order. (If split shipments
ever happen, that's a separate `shipments` table; out of scope now.)

---

## 5. Rules the portal owns

- **Idempotency — never double-book.** `createShipment` refuses if the order
  already has an `awb_number`. A duplicate AWB is a real cost and a confused
  customer. Re-print uses `label_url`/`carrier_meta`, it does not re-book.
- **Serviceability before price.** A quote for a pincode a carrier can't reach is
  noise; filter, then rank by price. Unknown (Blue Dart) counts as serviceable
  and is flagged as unverified.
- **Price shown is the contracted rate card, not retail.** Both carriers return
  estimates against *your* negotiated rates. Label it "est." and never present it
  to a customer as the delivery charge without the operator confirming — this is
  the same hazard as the quotation's delivery line.
- **COD is explicit, and gated.** Every booking carries `payment: prepaid | cod`.
  For a COD shipment: the COD amount is taken from the order (never typed fresh),
  shown for confirmation, and the destination is checked for **COD
  serviceability on that carrier** before booking — Delhivery exposes a
  COD Y/N per pincode; Blue Dart needs its COD customer code. If the chosen
  carrier can't COD that pincode, the booking is blocked with a clear message
  ("Delhivery can't COD 151001 — switch to the Blue Dart section or collect
  prepaid"), never silently re-routed. COD amount flows into the label + the
  carrier's COD field.
- **Carrier locks on AWB.** Once booked, `orders.carrier` is read-only for that
  order; switching carriers means cancel + re-book, deliberately.
- **Admin-only.** Every route is `requireAdmin`; the customer only ever sees the
  normalized status + AWB on their dashboard.

---

## 6. API surface (carrier-aware, mostly in place)

Keep the existing `/api/shipping/*` routes; make each resolve a carrier (from the
order's `carrier`, or an explicit `carrierId` in the body) and dispatch through
the registry. New/changed:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/shipping/rate/compare` | quote ALL configured+serviceable carriers for one parcel → sorted list |
| GET  | `/api/shipping/serviceability?pincode=` | per-carrier Y/N (cod/prepaid/reverse) |
| POST | `/api/shipping/waybill` | now takes `carrierId`; books via the chosen carrier, writes `carrier`, `awb_number`, `label_url`, `carrier_meta`, `rate_snapshot` |
| POST | `/api/shipping/pickup` | `carrierId`-aware; logs with `carrier` |
| POST | `/api/shipping/track-sync` | iterate in-transit AWBs **grouped by carrier**, poll each carrier, normalize, write `order_events` + `shipping_status` |
| GET  | `/api/shipping/balance` | Blue Dart only (returns "n/a" for carriers without it) |

---

## 7. The portal (admin screens)

One **Shipping Hub** with a carrier switcher at the top. It opens on the
**Delhivery** section (default); a tab/toggle switches to the **Blue Dart**
section. The two booking sections are near-identical (same component, different
carrier behind it) — the separation is about the operator consciously choosing a
carrier, not two different UIs to learn.

**Delhivery section (default, primary):**
1. Connected? + last sync chip.
2. **Book a shipment** — pick pickup address, confirm consignee (from the order),
   weight + dims, **payment toggle Prepaid / COD** (COD amount pre-filled from the
   order, read-only), an inline **serviceability + COD check** for the dest
   pincode, a rate estimate → **Book AWB + label** → **Register pickup**.
3. A COD shipment is blocked here if Delhivery can't COD that pincode, with a
   one-tap "switch to Blue Dart" (§5).

**Blue Dart section (separate, explicit):** the same Book-a-shipment panel, wired
to Blue Dart — used deliberately for premium/air or where Delhivery isn't
serviceable. Shows the Blue Dart balance.

**Shared across both (carrier-agnostic):**
4. **Serviceability checker** — a pincode → both carriers' Y/N (prepaid / COD /
   reverse), for answering a customer before they order.
5. **Tracking board** — every in-transit parcel across both carriers, normalized
   status, overdue/RTO surfaced, manual re-sync.
6. **Pickups** — unified pickup log (both carriers, app- and portal-booked).
7. **Pickup addresses** — origin locations, selectable per booking.

Build the **Delhivery section first** (it's the default and the new integration);
the Blue Dart section is the existing flow moved behind the carrier interface.

---

## 8. Scheduler

Reuse the existing **`pg_cron` + `pg_net`** job (`bluedart-track-sync`):
generalize it to poll per carrier (the route groups AWBs by `orders.carrier`).
One shared scheduler on Supabase, already proven, no Vercel-cron dependency.
(Fold the sourcing SLA nudge into the same pg_cron approach.)

---

## 9. Config / env (per carrier)

- **Blue Dart (exists):** `BLUEDART_API_BASE`, `BLUEDART_CONSUMER_KEY/SECRET`,
  `BLUEDART_LICENSE_KEY`, `BLUEDART_LOGIN_ID`, `BLUEDART_CUSTOMER_CODE`,
  `BLUEDART_ORIGIN_AREA`, `BLUEDART_ENV`.
- **Delhivery (new):** `DELHIVERY_API_TOKEN`, `DELHIVERY_API_BASE`
  (staging vs prod), `DELHIVERY_CLIENT_NAME`, registered pickup-location name(s).
  Confirm exact names/URLs in the Delhivery One developer portal.
- **Selection:** `app_settings.default_carrier = 'delhivery'` (the Hub opens on
  its section). No auto-select — the operator picks the section.

A carrier with missing env is simply absent from `configuredCarriers()` — the
portal degrades to whichever is configured, never errors.

---

## 10. Phasing

| Phase | Scope | Why here |
|---|---|---|
| 1 | Define the interface + normalized types (incl. `payment`/COD + serviceability); wrap the existing Blue Dart client behind it into its own **Blue Dart section**; route via the registry | Zero behaviour change — proves the abstraction, Blue Dart still works |
| 2 | **Delhivery adapter + its section as the default** (rate, serviceability incl. COD, shipment, pickup, track) against the sandbox, `VERIFY` each field | The primary new flow the owner wants |
| 3 | COD woven through both sections — payment toggle, COD-serviceability gate, COD amount onto label | Money/compliance correctness |
| 4 | Shared serviceability checker + unified tracking board + per-carrier track-sync; status-vocabulary hardened against real scans | One place to watch everything |

**Prerequisite:** Delhivery One API credentials (token + base URLs) from the
developer portal, and at least one registered Delhivery pickup location.

---

## 11. Non-negotiables

- One interface; carriers are plugins. Two explicit sections (Delhivery default,
  Blue Dart separate) — no silent cross-carrier auto-routing.
- Never double-book an AWB; never book a COD shipment to a carrier that can't COD
  the destination — block and tell the operator, don't re-route.
- The price shown is a contracted-rate estimate, labelled as such, never pushed
  to a customer as the delivery charge without operator confirmation.
- Status is normalized to the existing vocabulary so the customer sees the same
  words whoever ships.
- Reuse `bluedart.ts`, `pickup_addresses`, `pickups`, `order_events`, and the
  `pg_cron` poll. Two schedulers, or two status vocabularies, will diverge.
