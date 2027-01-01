import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getTelegramConfig } from "@/lib/chatbot/config";

export const dynamic = "force-dynamic";

// GET /api/cron/sla — the shared scheduler tick (blueprint §5.4; also used by the
// ops assistant per docs/OPS_ASSISTANT_HANDOFF.md §5 — build once, share).
//
// TRIGGER: an EXTERNAL scheduler, not Vercel Cron. Vercel's Hobby (free) plan
// only runs crons once per day, which is too coarse for a business-hours SLA, so
// this is driven by the n8n instance already used for the email webhook: a
// Schedule node (e.g. every 30–60 min during work hours) → HTTP Request GET to
// this path with header `Authorization: Bearer <CRON_SECRET>`. (If you ever move
// to a Vercel plan with sub-daily crons, just add a `crons` entry in vercel.json
// pointing here — the handler is unchanged.)
//
// Nudges the approver ONCE for any still-open sourcing request past its
// business-hours due_at (the deadline was computed in business hours at dispatch;
// here we just compare it to the wall clock and nudge once, stamping nudged_at so
// it never nags). Protected by CRON_SECRET: the caller must send it as a Bearer
// header; in dev with no secret set it runs open.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = req.headers.get("authorization") || "";
    if (header !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "Forbidden" }, { status: 401 });
    }
  }

  const nowIso = new Date().toISOString();
  const { data: overdue, error } = await supabaseAdmin
    .from("sourcing_requests")
    .select("id, customer_channel, customer_external_id, requested_parts, due_at")
    .in("status", ["awaiting_distributor", "needs_brand"])
    .not("due_at", "is", null)
    .lt("due_at", nowIso)
    .is("nudged_at", null)
    .limit(50);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!overdue || overdue.length === 0) return NextResponse.json({ nudged: 0 });

  const tg = getTelegramConfig();
  let nudged = 0;
  for (const r of overdue) {
    if (tg) {
      try {
        const parts = (Array.isArray(r.requested_parts) ? r.requested_parts : []).map((p: string) => `• ${p}`).join("\n");
        await fetch(`https://api.telegram.org/bot${tg.botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: tg.chatId,
            text: `⏰ SOURCING OVERDUE — no reply within the SLA.\nCustomer: ${r.customer_external_id ?? "?"} (${r.customer_channel ?? "?"})\n\n${parts}\n\nFollow up with the distributor.`,
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(8000),
        });
      } catch (e) {
        console.error(`[cron:sla] nudge send failed for ${r.id}: ${(e as Error).message}`);
      }
    }
    // Stamp regardless of send outcome so a transient Telegram failure doesn't
    // turn into a nag loop; a missed nudge is visible in the inbox's overdue list.
    await supabaseAdmin.from("sourcing_requests").update({ nudged_at: nowIso }).eq("id", r.id);
    nudged++;
  }

  return NextResponse.json({ nudged });
}
