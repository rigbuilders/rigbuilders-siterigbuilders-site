// lib/shipping/delhivery.ts
// ---------------------------------------------------------------------
// Delhivery One API client + ShippingCarrier adapter. THE DEFAULT CARRIER.
//
// Server-only. Reads secrets from process.env. Do not import into client code.
//
// Every endpoint path, query-param name and response field below is marked
// `VERIFY` where it must be confirmed against YOUR Delhivery One account's live
// API docs (Settings → API). Delhivery's published shapes are stable but vary a
// little by account/plan, so read calls degrade gracefully (never throw) and
// expose `raw` so you can fix any VERIFY spot by inspecting the real response.
// Only createShipment throws — because a booking with no AWB is a hard failure.
//
// Auth: a single API token sent as `Authorization: Token <token>` on every call.
// ---------------------------------------------------------------------

import type {
  ShippingCarrier,
  ServiceabilityRequest,
  Serviceability,
  ServiceState,
  RateRequest,
  RateQuote,
  ShipmentRequest,
  ShipmentResult,
  PickupRequest,
  PickupResult,
  NormTrack,
  NormScan,
} from "./carrier";

const ID = "delhivery";
const LABEL = "Delhivery";

const BASE = (process.env.DELHIVERY_API_BASE || "https://track.delhivery.com").replace(/\/$/, "");
const TOKEN = process.env.DELHIVERY_API_TOKEN || "";
const PICKUP_NAME = process.env.DELHIVERY_PICKUP_NAME || "";
const CLIENT_NAME = process.env.DELHIVERY_CLIENT_NAME || "";

export function isConfigured(): boolean {
  // A token + a registered pickup-location name are the minimum to book.
  return !!TOKEN && !!PICKUP_NAME;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Token ${TOKEN}`,
    Accept: "application/json",
    ...extra,
  };
}

function yn(v: any): ServiceState {
  const s = String(v ?? "").trim().toUpperCase();
  if (s === "Y" || s === "YES" || s === "TRUE" || s === "1") return "yes";
  if (s === "N" || s === "NO" || s === "FALSE" || s === "0") return "no";
  return "unknown";
}

// ---------------------------------------------------------------------
// 1. SERVICEABILITY — pincode lookup (prepaid / COD / pickup)
// ---------------------------------------------------------------------
async function serviceability(destPincode: string): Promise<Serviceability> {
  const base: Serviceability = {
    carrierId: ID,
    destPincode,
    prepaid: "unknown",
    cod: "unknown",
    pickup: "unknown",
  };
  if (!TOKEN) return { ...base, note: "Delhivery token not configured." };
  try {
    // VERIFY: path + query param name (`filter_codes`) + response shape.
    const url = `${BASE}/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(destPincode)}`;
    const res = await fetch(url, { headers: authHeaders(), cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    // VERIFY: Delhivery returns { delivery_codes: [ { postal_code: { cod, pre_paid, pickup, ... } } ] }
    const pc = data?.delivery_codes?.[0]?.postal_code || data?.delivery_codes?.[0] || null;
    if (!pc) {
      return { ...base, raw: data, note: res.ok ? "Pincode not found in Delhivery network." : `HTTP ${res.status}` };
    }
    return {
      ...base,
      prepaid: yn(pc.pre_paid ?? pc.prepaid),
      cod: yn(pc.cod ?? pc.cash),
      pickup: yn(pc.pickup),
      raw: data,
    };
  } catch (e: any) {
    return { ...base, note: e?.message || "Serviceability check failed." };
  }
}

// ---------------------------------------------------------------------
// 2. RATE — shipping cost estimate
// ---------------------------------------------------------------------
async function rate(req: RateRequest): Promise<RateQuote> {
  const base: RateQuote = { carrierId: ID, total: 0, currency: "INR" };
  if (!TOKEN) return { ...base, note: "Delhivery token not configured." };
  try {
    const grams = Math.max(1, Math.round((req.parcel.weightKg || 1) * 1000));
    const params = new URLSearchParams({
      md: "E", // VERIFY: mode — E(xpress) / S(urface)
      ss: "Delivered", // VERIFY: status filter
      d_pin: req.destPincode,
      o_pin: req.originPincode,
      cgm: String(grams), // chargeable weight in grams — VERIFY param name
      pt: req.payment === "cod" ? "COD" : "Pre-paid", // VERIFY values
    });
    if (req.payment === "cod") params.set("cod", String(req.codAmount || 0)); // VERIFY param
    // VERIFY: path (invoice/charges finder).
    const url = `${BASE}/api/kinko/v1/invoice/charges/.json?${params.toString()}`;
    const res = await fetch(url, { headers: authHeaders(), cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    // VERIFY: response is an array of charge objects; total in `total_amount`.
    const row = Array.isArray(data) ? data[0] : data?.[0] || data;
    const total = Number(row?.total_amount ?? row?.charge_DL ?? 0);
    return {
      ...base,
      total: Number.isFinite(total) ? total : 0,
      breakdown: row || null,
      note: !total ? "No rate figure returned — verify the charges endpoint for your account." : undefined,
      raw: data,
    };
  } catch (e: any) {
    return { ...base, note: e?.message || "Rate check failed." };
  }
}

// ---------------------------------------------------------------------
// 3. CREATE SHIPMENT — waybill + label
// ---------------------------------------------------------------------
async function createShipment(req: ShipmentRequest): Promise<ShipmentResult> {
  if (!isConfigured()) throw new Error("Delhivery not configured (token + pickup location required).");

  const isCOD = req.payment === "cod";
  // VERIFY: the shipment object's field names against your account's CMU spec.
  const shipment = {
    name: req.consignee.name,
    add: [req.consignee.addressLine1, req.consignee.addressLine2].filter(Boolean).join(", "),
    city: req.consignee.city || "",
    state: req.consignee.state || "",
    country: "India",
    pin: req.consignee.pincode,
    phone: req.consignee.phone,
    order: req.displayId, // your order reference
    payment_mode: isCOD ? "COD" : "Prepaid", // VERIFY exact casing
    cod_amount: isCOD ? req.codAmount : 0,
    total_amount: req.declaredValue,
    quantity: req.parcel.pieces,
    weight: Math.max(1, Math.round((req.parcel.weightKg || 1) * 1000)), // grams — VERIFY unit
    shipment_width: req.parcel.w,
    shipment_height: req.parcel.h,
    shipment_length: req.parcel.l,
    seller_name: CLIENT_NAME || "Rig Builders",
  };

  const payload = {
    shipments: [shipment],
    pickup_location: { name: PICKUP_NAME },
  };

  // Delhivery's CMU create expects form-urlencoded: format=json&data=<json-string>.
  const body = new URLSearchParams();
  body.set("format", "json");
  body.set("data", JSON.stringify(payload));

  // VERIFY: path /api/cmu/create.json
  const res = await fetch(`${BASE}/api/cmu/create.json`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/x-www-form-urlencoded" }),
    body: body.toString(),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));

  // VERIFY: success path → data.packages[0].waybill; failures → data.rmk / data.error.
  const pkg = data?.packages?.[0] || null;
  const awb = pkg?.waybill || pkg?.Waybill || "";
  const ok = (data?.success === true || data?.success === "true") && !!awb;
  if (!ok || !awb) {
    const reason = pkg?.remarks?.join?.(", ") || pkg?.remarks || data?.rmk || data?.error || JSON.stringify(data);
    throw new Error(`Delhivery create failed: ${reason}`);
  }

  // Label: Delhivery exposes a separate packing-slip endpoint; store the waybill
  // and let the label be fetched on demand. We surface a label URL if present.
  const labelUrl = pkg?.label || pkg?.packing_slip || undefined; // VERIFY field
  return { carrierId: ID, awb, labelUrl, raw: data };
}

// ---------------------------------------------------------------------
// 4. PICKUP REQUEST — after a shipment is created
// ---------------------------------------------------------------------
async function registerPickup(req: PickupRequest): Promise<PickupResult> {
  if (!isConfigured()) throw new Error("Delhivery not configured.");
  const time = (req.readyTime || "16:00").includes(":")
    ? req.readyTime || "16:00"
    : `${(req.readyTime || "1600").slice(0, 2)}:${(req.readyTime || "1600").slice(2, 4)}`;
  const payload = {
    pickup_location: PICKUP_NAME,
    pickup_date: req.date, // YYYY-MM-DD
    pickup_time: time, // HH:MM:SS — VERIFY granularity
    expected_package_count: req.pieces || 1,
  };
  // VERIFY: path /fm/request/new/
  const res = await fetch(`${BASE}/fm/request/new/`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  // VERIFY: response field carrying the pickup id.
  const token = String(data?.pickup_id || data?.pr_id || data?.id || "");
  if (!res.ok || !token) {
    throw new Error(`Delhivery pickup failed: ${data?.error || data?.message || JSON.stringify(data)}`);
  }
  return { carrierId: ID, token, raw: data };
}

// ---------------------------------------------------------------------
// 5. TRACKING
// ---------------------------------------------------------------------
async function track(awb: string): Promise<NormTrack> {
  const base: NormTrack = { carrierId: ID, awb, latest: "", scans: [], raw: null };
  if (!TOKEN) return { ...base };
  try {
    // VERIFY: path + query param (`waybill`).
    const url = `${BASE}/api/v1/packages/json/?waybill=${encodeURIComponent(awb)}`;
    const res = await fetch(url, { headers: authHeaders(), cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    // VERIFY: ShipmentData[0].Shipment.{Status.Status, Scans[].ScanDetail}
    const ship = data?.ShipmentData?.[0]?.Shipment || null;
    const rawScans = ship?.Scans || [];
    const scans: NormScan[] = rawScans
      .map((s: any) => {
        const d = s?.ScanDetail || s;
        return {
          status: d?.Scan || d?.Instructions || d?.ScanType || "",
          date: d?.ScanDateTime || d?.StatusDateTime,
          location: d?.ScannedLocation || d?.StatusLocation,
        };
      })
      .reverse(); // newest first
    const latest = ship?.Status?.Status || scans[0]?.status || "";
    return { carrierId: ID, awb, latest, scans, raw: data };
  } catch (e: any) {
    return { ...base };
  }
}

// ---------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------
export const delhiveryCarrier: ShippingCarrier = {
  id: ID,
  label: LABEL,
  supportsCOD: true,
  isConfigured,
  checkServiceability(req: ServiceabilityRequest) {
    return serviceability(req.destPincode);
  },
  quoteRate: rate,
  createShipment,
  registerPickup,
  track,
};
