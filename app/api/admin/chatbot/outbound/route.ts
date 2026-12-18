import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import {
  appendMessage,
  findOrCreateActiveConversation,
  findOrCreateUser,
  updateConversationStatus,
} from "@/lib/chatbot/conversation-store";
import {
  listApprovedTemplates,
  normalisePhone,
  previewTemplate,
  sendWhatsAppTemplate,
} from "@/lib/chatbot/whatsapp-outbound";

export const dynamic = "force-dynamic";

/**
 * Starting a WhatsApp conversation with a number that hasn't messaged us.
 *
 * GET  — the templates Meta has approved, so the admin picks from a list
 *        instead of typing a name and finding out on send.
 * POST — sends one, and creates the conversation so the thread appears in the
 *        inbox like any other.
 *
 * See lib/chatbot/whatsapp-outbound.ts for why a template is the only thing
 * that can be sent here. Short version: Meta will not deliver free-form text
 * to someone who hasn't written to us in the last 24 hours, and this is a
 * policy limit, not something we can code around.
 */

export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });

  const templates = await listApprovedTemplates();

  return NextResponse.json({
    templates,
    // The UI needs to explain an empty list, and "none approved yet" and
    // "we can't see your templates" need different advice.
    canList: Boolean(process.env.WA_BUSINESS_ACCOUNT_ID?.trim()),
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });

  const body = await req.json().catch(() => null);
  const rawPhone = typeof body?.phone === "string" ? body.phone : "";
  const templateName = typeof body?.templateName === "string" ? body.templateName.trim() : "";
  const language = typeof body?.language === "string" ? body.language.trim() : "en";
  const variables: string[] = Array.isArray(body?.variables)
    ? body.variables.map((v: unknown) => String(v ?? ""))
    : [];
  // What the template will actually read as once Meta fills it in. Passed from
  // the client so the inbox transcript shows the customer's words, not
  // "{{1}}" — the person reading this thread later needs to know what was
  // said, and the template name alone doesn't tell them.
  const renderedBody = typeof body?.renderedBody === "string" ? body.renderedBody.trim() : "";

  const phone = normalisePhone(rawPhone);
  if (!phone) {
    return NextResponse.json({ error: `"${rawPhone}" doesn't look like a valid phone number` }, { status: 400 });
  }
  if (!templateName) {
    return NextResponse.json({ error: "templateName is required" }, { status: 400 });
  }

  try {
    // Send first, record second. If Meta rejects it — unapproved template,
    // wrong parameter count, policy block — nothing should appear in the
    // inbox, because nothing reached the customer.
    await sendWhatsAppTemplate({ to: phone, templateName, language, variables });

    const user = await findOrCreateUser("whatsapp", phone);
    const conversation = await findOrCreateActiveConversation(user.id, "whatsapp");

    const transcript = renderedBody || previewTemplate(`[template: ${templateName}]`, variables);
    await appendMessage(conversation.id, "assistant", transcript, "human-template");

    // A conversation we started is one a person is already having. Leaving it
    // "active" would let the bot answer the customer's reply on its own,
    // halfway through whatever the admin reached out about.
    await updateConversationStatus(conversation.id, "handed_off");

    return NextResponse.json({ status: "ok", conversationId: conversation.id, phone });
  } catch (err) {
    const message = (err as Error).message;
    console.error(`[chatbot:outbound] template send to ${phone} failed: ${message}`);

    // Meta's own text is the useful part here — it names the template, the
    // parameter mismatch, or the policy. Surfacing a generic "send failed"
    // would throw away the only clue the admin has.
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
