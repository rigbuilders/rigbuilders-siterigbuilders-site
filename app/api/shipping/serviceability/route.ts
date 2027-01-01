import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { getCarrier, type ShipmentPayment } from "@/lib/shipping/carrier";

export const dynamic = "force-dynamic";

// POST { carrierId?, destPincode, payment?, codAmount? }
//   → whether the chosen carrier serves this pincode, for prepaid and/or COD.
// Admin only. Never throws on a carrier error — returns "unknown" so the UI can
// decide (Blue Dart always reports unknown; Delhivery returns a real answer).
export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const b = await req.json();
    if (!b?.destPincode) return NextResponse.json({ error: "destPincode is required." }, { status: 400 });
    const carrier = getCarrier(b.carrierId);
    if (!carrier.isConfigured()) {
      return NextResponse.json({ error: `${carrier.label} is not configured.` }, { status: 400 });
    }
    const payment: ShipmentPayment = b.payment === "cod" ? "cod" : "prepaid";
    const s = await carrier.checkServiceability({
      destPincode: String(b.destPincode),
      payment,
      codAmount: Number(b.codAmount) || 0,
    });
    return NextResponse.json({ ok: true, serviceability: s });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || "Serviceability check failed." }, { status: 500 });
  }
}
