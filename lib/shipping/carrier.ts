// lib/shipping/carrier.ts
// ---------------------------------------------------------------------
// Carrier abstraction for the shipment step of the order pipeline.
//
// One normalized interface that every courier implements. The booking UI and
// API routes talk to THIS, never to a carrier SDK directly, so Delhivery (the
// default) and Blue Dart are interchangeable and a third carrier is just one
// more adapter + one registry line.
//
// Server-only: adapters read secrets from process.env. Do not import into a
// client component.
// ---------------------------------------------------------------------

/** Prepaid vs Cash-on-Delivery — carrier-facing shipment mode. */
export type ShipmentPayment = "prepaid" | "cod";

/** Tri-state for "does this carrier deliver / accept COD at this pincode?". */
export type ServiceState = "yes" | "no" | "unknown";

export interface NormAddress {
  name: string;
  addressLine1: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  pincode: string;
  phone: string;
  email?: string;
}

export interface NormParcel {
  weightKg: number;
  l: number;
  w: number;
  h: number;
  pieces: number;
}

// ---- serviceability ----
export interface ServiceabilityRequest {
  destPincode: string;
  /** If the order is COD, pass the amount so COD serviceability is checked too. */
  payment: ShipmentPayment;
  codAmount?: number;
}
export interface Serviceability {
  carrierId: string;
  destPincode: string;
  /** Can the carrier deliver a PREPAID parcel here? */
  prepaid: ServiceState;
  /** Can the carrier deliver a COD parcel here (and collect the amount)? */
  cod: ServiceState;
  /** Does the carrier offer pickup at the origin serving this lane? */
  pickup: ServiceState;
  note?: string;
  raw?: any;
}

// ---- rate ----
export interface RateRequest {
  originPincode: string;
  destPincode: string;
  payment: ShipmentPayment;
  codAmount?: number;
  parcel: NormParcel;
  declaredValue: number;
}
export interface RateQuote {
  carrierId: string;
  total: number; // INR, 0 if the carrier didn't return a figure
  currency: string;
  transit?: string;
  breakdown?: any;
  note?: string;
  raw?: any;
}

// ---- shipment creation (AWB/label) ----
export interface ShipmentRequest {
  displayId: string;
  consignee: NormAddress;
  shipper?: NormAddress; // else the carrier's registered origin is used
  parcel: NormParcel;
  declaredValue: number;
  payment: ShipmentPayment;
  codAmount: number; // 0 when prepaid
}
export interface ShipmentResult {
  carrierId: string;
  awb: string;
  labelBase64?: string; // a base64 PDF/PNG label if the carrier returns one
  labelUrl?: string; // a hosted label URL if the carrier returns one instead
  raw: any;
}

// ---- pickup ----
export interface PickupRequest {
  date: string; // YYYY-MM-DD
  readyTime?: string; // "HHMM" or "HH:MM"
  closeTime?: string;
  pieces: number;
  weightKg: number;
  remarks?: string;
}
export interface PickupResult {
  carrierId: string;
  token: string;
  raw: any;
}

// ---- tracking ----
export interface NormScan {
  status: string;
  date?: string;
  location?: string;
}
export interface NormTrack {
  carrierId: string;
  awb: string;
  latest: string;
  scans: NormScan[];
  raw: any;
}

// ---------------------------------------------------------------------
// The interface every carrier adapter implements.
// ---------------------------------------------------------------------
export interface ShippingCarrier {
  readonly id: string; // 'delhivery' | 'bluedart'
  readonly label: string; // "Delhivery" | "Blue Dart"
  /** True when all required env/config is present so booking can actually run. */
  isConfigured(): boolean;
  /** Does this carrier support COD at all (regardless of a given pincode)? */
  readonly supportsCOD: boolean;

  checkServiceability(req: ServiceabilityRequest): Promise<Serviceability>;
  quoteRate(req: RateRequest): Promise<RateQuote>;
  createShipment(req: ShipmentRequest): Promise<ShipmentResult>;
  registerPickup(req: PickupRequest): Promise<PickupResult>;
  track(awb: string): Promise<NormTrack>;
}

// ---------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------
// Adapters are registered lazily to keep carrier SDK module-load side effects
// (env reads) out of code paths that don't ship anything.
import { bluedartCarrier } from "./bluedart-adapter";
import { delhiveryCarrier } from "./delhivery";

const REGISTRY: Record<string, ShippingCarrier> = {
  [delhiveryCarrier.id]: delhiveryCarrier,
  [bluedartCarrier.id]: bluedartCarrier,
};

/** The app-wide default carrier id. Delhivery per the multi-carrier design. */
export const DEFAULT_CARRIER_ID = "delhivery";

export function getCarrier(id?: string | null): ShippingCarrier {
  const key = (id || DEFAULT_CARRIER_ID).toLowerCase();
  const c = REGISTRY[key];
  if (!c) throw new Error(`Unknown carrier: ${id}`);
  return c;
}

/** All carriers, default first, with a live configured flag for the UI. */
export function listCarriers(): Array<{ id: string; label: string; supportsCOD: boolean; configured: boolean; isDefault: boolean }> {
  return Object.values(REGISTRY)
    .map((c) => ({
      id: c.id,
      label: c.label,
      supportsCOD: c.supportsCOD,
      configured: c.isConfigured(),
      isDefault: c.id === DEFAULT_CARRIER_ID,
    }))
    .sort((a, b) => (a.isDefault === b.isDefault ? 0 : a.isDefault ? -1 : 1));
}
