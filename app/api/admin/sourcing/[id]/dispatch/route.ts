import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";
import { getSlaSettings, computeDueAt } from "@/lib/chatbot/sla";
import { sendWhatsAppTemplate } from "@/lib/chatbot/whatsapp-outbound";
import { getTelegramConfig } from "@/lib/chatbot/config";

export const dynamic = "force-dynamic";

// POST /api/admin/sourcing/:id/dispatch
// Sends the request to the distributor (+ notifies the approver) and STARTS the
// SLA clock: stamps dispatched_at and computes the business-hours due_at (§5.4).
// Messaging is best-effort — the clock + record must be set even if a send fails,
// and the owner can message manually; a failed Telegram/WhatsApp send must never
// make the dispatch itself fail. Admin-gated.
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const { data: r, error } = await supabaseAdmin.from("sourcing_requests").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!r) return NextResponse.json({ error: "Sourcing request not found." }, { status: 404 });

  const requested: string[] = Array.isArray(r.requested_parts) ? r.requested_parts : [];
  const partsText = requested.map((p) => `• ${p}`).join("\n");
  const message = `Hi! Could you please share availability + distributor price (with brand) for:\n\n${partsText}\n\nThanks.`;

  // Start the clock now — dispatch is when the request actually goes out.
  const settings = await getSlaSettings();
  const now = new Date();
  const dueAt = computeDueAt(now, settings);

  const { error: upErr } = await supabaseAdmin
    .from("sourcing_requests")
    .update({
      status: "awaiting_distributor",
      dispatched_at: now.toISOString(),
      due_at: dueAt.toISOString(),
      updated_at: now.toISOString(),
    })
    .eq("id", id);
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  const sent: string[] = [];

  // Distributor — WhatsApp template (free-form can't reach a number that hasn't
  // messaged us). Needs an approved single-body-parameter template + numbers.
  const template = process.env.QUOTE_ALERT_TEMPLATE?.trim();
  const phones = (process.env.DISTRIBUTOR_PHONES || "").split(",").map((p) => p.trim()).filter(Boolean);
  if (template && phones.length) {
    for (const to of phones) {
      try {
        await sendWhatsAppTemplate({ to, templateName: template, language: process.env.QUOTE_ALERT_TEMPLATE_LANG || "en", variables: [message] });
        sent.push(`whatsapp:${to}`);
      } catch (e) {
        console.error(`[sourcing:dispatch] distributor template to ${to} failed: ${(e as Error).message}`);
      }
    }
  }

  // Approver — Telegram note (free-form, no template needed).
  const tg = getTelegramConfig();
  if (tg) {
    try {
      await fetch(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: tg.chatId,
          text: `SOURCING DISPATCHED\nCustomer: ${r.customer_external_id ?? "?"} (${r.customer_channel ?? "?"})\nDue by ${dueAt.toLocaleString("en-IN")}\n\n${message}`,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(8000),
      });
      sent.push("telegram:approver");
    } catch (e) {
      console.error(`[sourcing:dispatch] approver notify failed: ${(e as Error).message}`);
    }
  }

  return NextResponse.json({ ok: true, dueAt: dueAt.toISOString(), dispatchedTo: sent, message });
}
