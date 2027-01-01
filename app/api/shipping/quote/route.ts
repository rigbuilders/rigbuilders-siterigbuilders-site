import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/adminAuth";
import { getCarrier, type ShipmentPayment } from "@/lib/shipping/carrier";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// POST { carrierId?, orderId?, originPincode?, destPincode?, payment?, codAmount?,
//        weightKg?, dims?, declaredValue? }
//   → estimated charge + transit for the chosen carrier. Admin only.
// If orderId is given, missing fields are derived from the order + default pickup.
export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const b = await req.json();
    const carrier = getCarrier(b.carrierId);
    if (!carrier.isConfigured()) {
      return NextResponse.json({ error: `${carrier.label} is not configured.` }, { status: 400 });
    }

    let destPincode = b.destPincode ? String(b.destPincode) : "";
    let payment: ShipmentPayment = b.payment === "cod" ? "cod" : "prepaid";
    let codAmount = Number(b.codAmount) || 0;
    let weightKg = Number(b.weightKg) || 0;
    let dims = b.dims || {};
    let declaredValue = Number(b.declaredValue) || 0;

    if (b.orderId) {
      const { data: order } = await admin.from("orders").select("*").eq("id", b.orderId).single();
      if (order) {
        const sa = order.shipping_address || {};
        destPincode = destPincode || sa.pincode || "";
        const isCOD = order.payment_mode === "COD" || order.payment_mode === "PARTIAL_COD";
        payment = b.payment ? payment : isCOD ? "cod" : "prepaid";
        codAmount = codAmount || (isCOD ? Number(order.pending_amount) || Number(order.total_amount) || 0 : 0);
        weightKg = weightKg || Number(order.packed_weight_kg) || 1;
        dims = Object.keys(dims).length ? dims : order.box_dimensions || {};
        declaredValue = declaredValue || Number(order.total_amount) || 0;
      }
    }

    let originPincode = b.originPincode ? String(b.originPincode) : "";
    if (!originPincode) {
      const { data: pa } = await admin.from("pickup_addresses").select("pincode").eq("is_default", true).maybeSingle();
      originPincode = pa?.pincode || "";
    }
    if (!originPincode || !destPincode) {
      return NextResponse.json({ error: "Origin and destination pincodes are required (set a default pickup address)." }, { status: 400 });
    }

    const quote = await carrier.quoteRate({
      originPincode,
      destPincode,
      payment,
      codAmount,
      parcel: {
        weightKg: weightKg || 1,
        l: Number(dims.l) || 40,
        w: Number(dims.w) || 40,
        h: Number(dims.h) || 40,
        pieces: Number(dims.pieces) || 1,
      },
      declaredValue,
    });

    return NextResponse.json({ ok: true, quote });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || "Rate check failed." }, { status: 500 });
  }
}
