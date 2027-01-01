import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { listCarriers, DEFAULT_CARRIER_ID } from "@/lib/shipping/carrier";

export const dynamic = "force-dynamic";

// GET → the carriers the shipment step can use, default first, each with a live
// `configured` flag so the UI can disable a carrier that's missing its env.
export async function GET(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  return NextResponse.json({ ok: true, defaultCarrierId: DEFAULT_CARRIER_ID, carriers: listCarriers() });
}
