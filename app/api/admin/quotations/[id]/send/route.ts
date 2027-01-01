import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/adminAuth";
import { generateQuotationPDF, deliveryOpts, type QuotationItem } from "@/lib/chatbot/quotation-pdf";
import { generateQuotationNo } from "@/lib/id-generator";
import { resolveReplyTarget, sendAgentMedia } from "@/lib/chatbot/agent-reply";
import { getReplyWindow, outsideWindowMessage, OUTSIDE_WINDOW_CODE } from "@/lib/chatbot/reply-window";
import { sendWhatsAppTemplate } from "@/lib/chatbot/whatsapp-outbound";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// POST /api/admin/quotations/:id/send — THE ONLY path that delivers a quotation
// to a customer. Heavily gated (blueprint §4):
//   1. refuse unless pipeline_status = 'approved'
//   2. refuse a build quote (percent_only) when delivery_confirmed is false
//   3. check the 24h reply window — free-form inside, approved template outside
//   4. attach the PDF
//   5. write sent_at / sent_channel / pipeline_status='sent' / status='final'
//   6. create/match the customer (email then phone)
// Admin-gated. Nothing here reaches a customer without a human having approved.
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const { data: q, error } = await admin.from("quotations").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!q) return NextResponse.json({ error: "Quotation not found." }, { status: 404 });

  // 1 + 2 — gates.
  if (q.pipeline_status !== "approved") {
    return NextResponse.json({ error: "This quotation must be approved before it can be sent." }, { status: 409 });
  }
  if (q.pricing_mode === "percent_only" && !q.delivery_confirmed) {
    return NextResponse.json({ error: "Confirm the delivery charge before sending this build quote." }, { status: 409 });
  }

  // Recipient: the originating conversation (chatbot/website quotes). Admin-built
  // quotes with no conversation are sent from the builder, not here.
  const conversationId: string | null = q.conversation_id;
  if (!conversationId) {
    return NextResponse.json({ error: "This quotation has no conversation to deliver to. Use the builder's send for admin-built quotes." }, { status: 400 });
  }
  const target = await resolveReplyTarget(conversationId);
  if (!target) return NextResponse.json({ error: "Could not resolve the customer to deliver to." }, { status: 400 });

  // 4 — build + upload the PDF (to the public chatbot-media bucket so Meta can
  // fetch it as a document). Number assigned now if it doesn't have one yet.
  const quotationNo = q.quotation_no || (await generateQuotationNo(admin));
  const items: QuotationItem[] = [];
  for (const c of q.data?.cats || []) {
    for (const p of c.parts || []) {
      if (!p?.name) continue;
      const qty = Number(p.qty) || 1;
      items.push({ name: qty > 1 ? `${p.name} ×${qty}` : p.name, price: (Number(p.price) || 0) * qty, category: c.dbCat || null });
    }
  }

  let pdfUrl: string;
  try {
    const pdf = await generateQuotationPDF(items, {
      quotationNo,
      customerName: q.customer || undefined,
      buildName: q.title || undefined,
      customerEmail: q.show_email ? q.customer_email || undefined : undefined,
      customerPhone: q.show_phone ? q.customer_phone || undefined : undefined,
      customerAddress: q.show_address ? q.customer_address || undefined : undefined,
      validUntil: q.valid_until || undefined,
      quoteDate: q.quote_date || undefined,
      ...deliveryOpts(q.data?.deliveryMode, q.delivery),
      gst: { show: q.data?.showGst !== false, location: (q.gst_location as "punjab" | "outside") || "punjab", inclusive: !!q.gst_inclusive },
    });
    const objectPath = `quotations/${id}/${Date.now()}-${quotationNo}.pdf`;
    const { error: upErr } = await admin.storage.from("chatbot-media").upload(objectPath, pdf, { contentType: "application/pdf", upsert: true });
    if (upErr) throw new Error(upErr.message);
    pdfUrl = admin.storage.from("chatbot-media").getPublicUrl(objectPath).data.publicUrl;
  } catch (e) {
    return NextResponse.json({ error: `PDF generation/upload failed: ${(e as Error).message}` }, { status: 500 });
  }

  // 3 — deliver, respecting the reply window.
  const caption = `Here's your quotation ${quotationNo}. Let us know if you'd like to proceed or adjust anything.`;
  let delivered = false;
  let deliveryNote = "";

  if (target.channel === "website") {
    const res = await sendAgentMedia(target, pdfUrl, "document", caption);
    delivered = res.ok;
    deliveryNote = res.ok ? "website" : res.error || "website send failed";
  } else {
    const windowState = await getReplyWindow(conversationId, target.channel);
    if (windowState.open) {
      const res = await sendAgentMedia(target, pdfUrl, "document", caption);
      delivered = res.ok;
      deliveryNote = res.ok ? "free-form (in window)" : res.error || "send failed";
    } else {
      // Outside 24h → only an approved template can go out. Send a text template
      // that invites a reply; the PDF follows free-form once they respond (§4.5).
      const template = process.env.QUOTE_SEND_TEMPLATE?.trim() || process.env.QUOTE_ALERT_TEMPLATE?.trim();
      if (!template) {
        return NextResponse.json({ error: outsideWindowMessage(windowState.lastInboundAt), code: OUTSIDE_WINDOW_CODE }, { status: 409 });
      }
      try {
        await sendWhatsAppTemplate({
          to: target.externalUserId,
          templateName: template,
          language: process.env.QUOTE_ALERT_TEMPLATE_LANG || "en",
          variables: [`Your quotation ${quotationNo} is ready. Reply here and we'll share it right away.`],
        });
        delivered = true;
        deliveryNote = "template (outside window) — PDF follows on reply";
      } catch (e) {
        return NextResponse.json({ error: `Template send failed: ${(e as Error).message}`, code: OUTSIDE_WINDOW_CODE }, { status: 502 });
      }
    }
  }

  if (!delivered) {
    return NextResponse.json({ error: `Delivery failed: ${deliveryNote}` }, { status: 502 });
  }

  // 6 — create/match the customer (email then phone), same order as /api/admin/customers.
  let customerId: string | null = q.customer_id || null;
  try {
    if (!customerId) {
      const email = (q.customer_email || "").trim().toLowerCase();
      const phone = (q.customer_phone || "").trim();
      let existing: any = null;
      if (email) existing = (await admin.from("customers").select("id").ilike("email", email).limit(1)).data?.[0] || null;
      if (!existing && phone) existing = (await admin.from("customers").select("id").eq("phone", phone).limit(1)).data?.[0] || null;
      if (existing) customerId = existing.id;
      else if (email || phone) {
        customerId = (await admin.from("customers").insert({ name: q.customer || null, email: email || null, phone: phone || null, source: "quotation" }).select("id").single()).data?.id || null;
      }
    }
  } catch (e) {
    console.error(`[quotations:send] customer link failed (non-fatal): ${(e as Error).message}`);
  }

  // 5 — stamp sent.
  const { error: upErr } = await admin
    .from("quotations")
    .update({
      pipeline_status: "sent",
      status: "final", // final = sent (existing meaning)
      quotation_no: quotationNo,
      sent_at: new Date().toISOString(),
      sent_channel: target.channel,
      customer_id: customerId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  return NextResponse.json({ ok: true, quotationNo, delivery: deliveryNote });
}
