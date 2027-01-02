import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { requireAdmin } from "@/lib/adminAuth";
import { sendAwbWhatsApp } from "@/lib/shipping/awbNotify";
import OrderDispatchedEmail from "@/components/emails/OrderDispatchedEmail";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const CARRIER_LABEL: Record<string, string> = { delhivery: "Delhivery", bluedart: "Blue Dart" };

// Build a public tracking URL for the carrier. Returns null when there's no AWB
// (or an unknown carrier) so the email simply omits the track button.
function trackingUrlFor(carrier: string, awb?: string | null): string | null {
  if (!awb) return null;
  const c = (carrier || "").toLowerCase();
  if (c === "delhivery") return `https://www.delhivery.com/track/package/${encodeURIComponent(awb)}`;
  if (c === "bluedart") return `https://www.bluedart.com/tracking?trackingNo=${encodeURIComponent(awb)}`;
  return null;
}

// POST { orderId, awb?, channels? } → tell the customer their order is dispatched.
//   - Email ALWAYS (via Resend) — works with or without a tracking number and
//     regardless of carrier, so it's reliable even before Delhivery is connected.
//   - WhatsApp best-effort: only if an AWB exists and WhatsApp is configured.
// Admin only. Non-destructive; safe to press more than once (logs each send).
export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const { orderId, awb: awbIn, channels } = await req.json();
    if (!orderId) return NextResponse.json({ error: "orderId is required." }, { status: 400 });

    const { data: order } = await admin
      .from("orders")
      .select("id, display_id, full_name, email, phone, carrier, awb_number, shipping_address")
      .eq("id", orderId)
      .single();
    if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });

    const awb = (awbIn || order.awb_number || "").toString().trim() || null;
    const carrierLabel = CARRIER_LABEL[(order.carrier || "").toLowerCase()] || (order.carrier || "");
    const trackingUrl = trackingUrlFor(order.carrier || "", awb);

    const want = Array.isArray(channels) && channels.length ? channels : ["email", "whatsapp"];
    const result: { email?: { ok: boolean; error?: string }; whatsapp?: { ok: boolean; error?: string } } = {};

    // ---- EMAIL (primary, always available) ----
    if (want.includes("email")) {
      const to = (order.email || order.shipping_address?.email || "").trim();
      if (!to) {
        result.email = { ok: false, error: "No email on file for this customer." };
      } else if (!process.env.RESEND_API_KEY) {
        result.email = { ok: false, error: "Email not configured (RESEND_API_KEY)." };
      } else {
        try {
          const resend = new Resend(process.env.RESEND_API_KEY);
          const { error } = await resend.emails.send({
            from: "Rig Builders <support@rigbuilders.in>",
            to: [to],
            subject: `Dispatched: ${order.display_id}${awb ? ` · ${carrierLabel} ${awb}` : ""}`,
            react: OrderDispatchedEmail({ order, carrierLabel, awb, trackingUrl }),
          });
          if (error) result.email = { ok: false, error: (error as any)?.message || "Email send failed." };
          else {
            result.email = { ok: true };
            await admin.from("order_events").insert({
              order_id: order.id, status: "shipped", source: "email",
              note: `Dispatch email sent to ${to}${awb ? ` (AWB ${awb})` : ""}`,
            });
          }
        } catch (e: any) {
          result.email = { ok: false, error: e?.message || "Email send failed." };
        }
      }
    }

    // ---- WHATSAPP (best-effort; needs an AWB + configured Cloud API + template) ----
    if (want.includes("whatsapp")) {
      if (!awb) {
        result.whatsapp = { ok: false, error: "No tracking number yet — WhatsApp template needs one." };
      } else {
        const wa = await sendAwbWhatsApp(admin, order, awb);
        result.whatsapp = wa.ok ? { ok: true } : { ok: false, error: wa.error };
      }
    }

    const anyOk = !!(result.email?.ok || result.whatsapp?.ok);
    return NextResponse.json({ ok: anyOk, result, awb, carrier: order.carrier || null });
  } catch (e: any) {
    console.error("notify-dispatch error:", e);
    return NextResponse.json({ error: e.message || "Server error." }, { status: 500 });
  }
}
