import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/adminAuth";
import { getCarrier, type ShipmentPayment, type NormAddress } from "@/lib/shipping/carrier";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// POST {
//   orderId, carrierId?,            // carrier defaults to the app default (Delhivery)
//   payment?,                        // 'prepaid' | 'cod' — else derived from the order
//   weightKg?, dims?,                // parcel overrides (else from the order)
//   schedulePickup?, pickupDate?, pickupReadyTime?, pickupCloseTime?
// }
//   → books the shipment (AWB + label) with the chosen carrier and stores it on
//     the order. This is the Shipping stage that runs BEFORE Docs & Dispatch.
//
// COD rule: COD is explicit and gated. If the order is COD and the carrier does
// not serve COD at the destination pincode, booking is BLOCKED (409) — never
// silently rerouted to the other carrier. The admin picks the carrier.
export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const b = await req.json();
    if (!b?.orderId) return NextResponse.json({ error: "orderId is required." }, { status: 400 });

    const carrier = getCarrier(b.carrierId);
    if (!carrier.isConfigured()) {
      return NextResponse.json({ error: `${carrier.label} is not configured — set its API credentials first.` }, { status: 400 });
    }

    const { data: order, error } = await admin.from("orders").select("*").eq("id", b.orderId).single();
    if (error || !order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
    if (order.awb_number) {
      return NextResponse.json({ error: `Order already has AWB ${order.awb_number} (${order.carrier}). Cancel it before re-booking.` }, { status: 409 });
    }

    const sa = order.shipping_address || {};
    const destPincode = String(sa.pincode || "");
    if (!destPincode) return NextResponse.json({ error: "Order has no shipping pincode." }, { status: 400 });

    const orderIsCOD = order.payment_mode === "COD" || order.payment_mode === "PARTIAL_COD";
    const payment: ShipmentPayment = b.payment === "cod" ? "cod" : b.payment === "prepaid" ? "prepaid" : orderIsCOD ? "cod" : "prepaid";
    const codAmount = payment === "cod" ? Number(b.codAmount) || Number(order.pending_amount) || Number(order.total_amount) || 0 : 0;

    // ---- COD gate ----
    if (payment === "cod" && !carrier.supportsCOD) {
      return NextResponse.json({ error: `${carrier.label} does not support COD.` }, { status: 409 });
    }

    // ---- serviceability gate (block, never reroute) ----
    const svc = await carrier.checkServiceability({ destPincode, payment, codAmount });
    if (payment === "cod" && svc.cod === "no") {
      return NextResponse.json(
        { error: `${carrier.label} does not deliver COD to ${destPincode}. Choose the other carrier or switch the order to prepaid.`, serviceability: svc },
        { status: 409 }
      );
    }
    if (payment === "prepaid" && svc.prepaid === "no") {
      return NextResponse.json(
        { error: `${carrier.label} does not deliver to ${destPincode}. Choose the other carrier.`, serviceability: svc },
        { status: 409 }
      );
    }

    // ---- default pickup address (origin + shipper) ----
    const { data: pa } = await admin.from("pickup_addresses").select("*").eq("is_default", true).maybeSingle();
    const shipper: NormAddress | undefined = pa
      ? {
          name: pa.contact_name || "Rig Builders",
          addressLine1: pa.address_line1,
          addressLine2: pa.address_line2 || undefined,
          city: pa.city,
          state: pa.state,
          pincode: pa.pincode,
          phone: pa.phone,
        }
      : undefined;

    const dims = b.dims || order.box_dimensions || {};
    const parcel = {
      weightKg: Number(b.weightKg) || Number(order.packed_weight_kg) || 1,
      l: Number(dims.l) || 40,
      w: Number(dims.w) || 40,
      h: Number(dims.h) || 40,
      pieces: Number(dims.pieces) || 1,
    };
    const declaredValue = Number(order.total_amount) || 0;

    // ---- rate snapshot (best-effort, never blocks booking) ----
    let rateSnapshot: any = null;
    if (shipper?.pincode) {
      try {
        const q = await carrier.quoteRate({ originPincode: shipper.pincode, destPincode, payment, codAmount, parcel, declaredValue });
        rateSnapshot = { carrier: carrier.id, total: q.total, currency: q.currency, transit: q.transit || null, at: new Date().toISOString() };
      } catch { /* ignore */ }
    }

    // ---- create shipment ----
    const consignee: NormAddress = {
      name: sa.fullName || sa.name || order.full_name || "Customer",
      addressLine1: sa.addressLine1 || sa.address || order.address || "",
      addressLine2: sa.addressLine2 || "",
      city: sa.city || "",
      state: sa.state || "",
      pincode: destPincode,
      phone: sa.phone || order.phone || "",
      email: sa.email || order.email || "",
    };

    const result = await carrier.createShipment({
      displayId: order.display_id,
      consignee,
      shipper,
      parcel,
      declaredValue,
      payment,
      codAmount,
    });

    const labelUrl = result.labelBase64
      ? `data:application/pdf;base64,${result.labelBase64}`
      : result.labelUrl || order.label_url || null;

    await admin.from("orders").update({
      carrier: carrier.id,
      awb_number: result.awb,
      label_url: labelUrl,
      shipment_payment: payment,
      carrier_meta: result.raw ?? null,
      rate_snapshot: rateSnapshot,
      packed_weight_kg: parcel.weightKg,
      box_dimensions: { l: parcel.l, w: parcel.w, h: parcel.h, pieces: parcel.pieces },
      shipping_address: { ...sa, tracking_id: result.awb },
    }).eq("id", order.id);

    await admin.from("order_events").insert({
      order_id: order.id,
      status: order.status || "ready_to_ship",
      source: carrier.id,
      note: `Shipment booked with ${carrier.label} — AWB ${result.awb} (${payment.toUpperCase()}${payment === "cod" ? ` ₹${codAmount}` : ""})`,
    });

    // ---- optional pickup ----
    let pickup: { token: string } | null = null;
    if (b.schedulePickup && b.pickupDate) {
      try {
        const pk = await carrier.registerPickup({
          date: String(b.pickupDate),
          readyTime: b.pickupReadyTime,
          closeTime: b.pickupCloseTime,
          pieces: parcel.pieces,
          weightKg: parcel.weightKg,
          remarks: order.display_id,
        });
        pickup = { token: pk.token };
        await admin.from("orders").update({ pickup_token: pk.token, pickup_date: b.pickupDate }).eq("id", order.id);
        await admin.from("pickups").upsert(
          {
            token: pk.token,
            carrier: carrier.id,
            pickup_date: b.pickupDate,
            ready_time: b.pickupReadyTime || null,
            close_time: b.pickupCloseTime || null,
            pieces: parcel.pieces,
            weight_kg: parcel.weightKg,
            location_label: pa?.label || sa.city || null,
            order_display_id: order.display_id || null,
            status: "scheduled",
            source: "app",
          },
          { onConflict: "token" }
        );
        await admin.from("order_events").insert({
          order_id: order.id,
          status: order.status || "ready_to_ship",
          source: carrier.id,
          note: `Pickup scheduled for ${b.pickupDate} (token ${pk.token})`,
        });
      } catch (pe: any) {
        // Shipment is booked; pickup failure is non-fatal — surface it so the admin retries.
        return NextResponse.json({
          ok: true,
          awb: result.awb,
          carrier: carrier.id,
          payment,
          label: !!labelUrl,
          serviceability: svc,
          rate: rateSnapshot,
          pickupError: pe.message || "Pickup scheduling failed — book it from the pickups page.",
        });
      }
    }

    return NextResponse.json({
      ok: true,
      awb: result.awb,
      carrier: carrier.id,
      payment,
      label: !!labelUrl,
      serviceability: svc,
      rate: rateSnapshot,
      pickup,
    });
  } catch (e: any) {
    console.error("Book shipment error:", e);
    return NextResponse.json({ error: e.message || "Booking failed." }, { status: 500 });
  }
}
