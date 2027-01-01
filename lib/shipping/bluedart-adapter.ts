// lib/shipping/bluedart-adapter.ts
// ---------------------------------------------------------------------
// Wraps the existing Blue Dart client (lib/shipping/bluedart.ts) in the
// normalized ShippingCarrier interface. No Blue Dart logic is duplicated —
// this only maps normalized types <-> the client's own shapes.
//
// Blue Dart's apigateway does NOT expose a public pincode-serviceability call,
// so checkServiceability returns "unknown" (the booking UI then lets the admin
// proceed on their own judgement — Blue Dart is a deliberate, manual choice in
// the multi-carrier design, never an automatic fallback).
// ---------------------------------------------------------------------

import {
  isConfigured as bdConfigured,
  generateWaybill,
  registerPickup as bdRegisterPickup,
  track as bdTrack,
  getRate as bdGetRate,
} from "./bluedart";
import type {
  ShippingCarrier,
  ServiceabilityRequest,
  Serviceability,
  RateRequest,
  RateQuote,
  ShipmentRequest,
  ShipmentResult,
  PickupRequest,
  PickupResult,
  NormTrack,
} from "./carrier";

const ID = "bluedart";
const LABEL = "Blue Dart";

export const bluedartCarrier: ShippingCarrier = {
  id: ID,
  label: LABEL,
  supportsCOD: true,

  isConfigured() {
    return bdConfigured();
  },

  async checkServiceability(req: ServiceabilityRequest): Promise<Serviceability> {
    // No public serviceability API on the apigateway — report unknown so the UI
    // surfaces it honestly rather than guessing a false "yes"/"no".
    return {
      carrierId: ID,
      destPincode: req.destPincode,
      prepaid: "unknown",
      cod: "unknown",
      pickup: "unknown",
      note: "Blue Dart has no public serviceability check — confirm the lane in the Blue Dart portal before booking.",
    };
  },

  async quoteRate(req: RateRequest): Promise<RateQuote> {
    const r = await bdGetRate({
      originPincode: req.originPincode,
      destPincode: req.destPincode,
      weightKg: req.parcel.weightKg,
      pieces: req.parcel.pieces,
      declaredValue: req.declaredValue,
      isCOD: req.payment === "cod",
      codAmount: req.codAmount || 0,
      dims: { l: req.parcel.l, w: req.parcel.w, h: req.parcel.h },
    });
    return {
      carrierId: ID,
      total: r.total,
      currency: r.currency,
      transit: r.transit,
      breakdown: r.breakdown,
      note: r.total === 0 ? "No live rate returned — Blue Dart account likely prices off a contracted rate card." : undefined,
      raw: r.raw,
    };
  },

  async createShipment(req: ShipmentRequest): Promise<ShipmentResult> {
    const wb = await generateWaybill({
      displayId: req.displayId,
      consignee: {
        name: req.consignee.name,
        addressLine1: req.consignee.addressLine1,
        addressLine2: req.consignee.addressLine2,
        city: req.consignee.city || "",
        state: req.consignee.state || "",
        pincode: req.consignee.pincode,
        phone: req.consignee.phone,
        email: req.consignee.email,
      },
      weightKg: req.parcel.weightKg,
      dims: { l: req.parcel.l, w: req.parcel.w, h: req.parcel.h, pieces: req.parcel.pieces },
      declaredValue: req.declaredValue,
      isCOD: req.payment === "cod",
      codAmount: req.codAmount,
      shipper: req.shipper
        ? {
            name: req.shipper.name,
            addressLine1: req.shipper.addressLine1,
            addressLine2: req.shipper.addressLine2,
            city: req.shipper.city || "",
            state: req.shipper.state || "",
            pincode: req.shipper.pincode,
            phone: req.shipper.phone,
          }
        : undefined,
    });
    return { carrierId: ID, awb: wb.awb, labelBase64: wb.labelBase64, raw: wb.raw };
  },

  async registerPickup(req: PickupRequest): Promise<PickupResult> {
    const r = await bdRegisterPickup({
      date: req.date,
      time: req.readyTime,
      closeTime: req.closeTime,
      pieces: req.pieces,
      weightKg: req.weightKg,
      remarks: req.remarks,
    });
    return { carrierId: ID, token: r.token, raw: r.raw };
  },

  async track(awb: string): Promise<NormTrack> {
    const r = await bdTrack(awb);
    return { carrierId: ID, awb: r.awb, latest: r.latest, scans: r.scans, raw: r.raw };
  },
};
