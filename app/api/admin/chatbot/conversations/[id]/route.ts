import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { updateConversationStatus } from "@/lib/chatbot/conversation-store";
import { getReplyWindow, outsideWindowMessage } from "@/lib/chatbot/reply-window";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/chatbot/conversations/:id — full message thread for one
 * conversation, oldest first, for the admin inbox detail view.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });
  }

  const { id } = await params;

  const { data: conversation, error: convError } = await supabaseAdmin
    .from("chatbot_conversations")
    .select(
      `id, channel, status, updated_at, created_at, attention_cleared_at,
       chatbot_users ( display_name, channel_identities )`
    )
    .eq("id", id)
    .maybeSingle();

  if (convError) {
    return NextResponse.json({ error: convError.message }, { status: 500 });
  }
  if (!conversation) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  const { data: messages, error: msgError } = await supabaseAdmin
    .from("chatbot_messages")
    .select("id, role, content, provider, created_at, media_url, media_type")
    .eq("conversation_id", id)
    .order("created_at", { ascending: true });

  if (msgError) {
    return NextResponse.json({ error: msgError.message }, { status: 500 });
  }

  // Whether a plain reply can still be sent. Returned on every thread so the
  // admin sees it before typing rather than after pressing Send — outside the
  // 24-hour window Meta rejects the message, and discovering that after
  // writing a paragraph is how a customer ends up unanswered.
  const channel = (conversation as { channel?: string }).channel ?? "";
  const window = await getReplyWindow(id, channel);
  const sendWindow = {
    ...window,
    label: window.open ? "" : outsideWindowMessage(window.lastInboundAt),
  };

  return NextResponse.json({ conversation, messages: messages ?? [], sendWindow });
}

/**
 * PATCH /api/admin/chatbot/conversations/:id — update status
 * (active = bot auto-replies, handed_off = paused for this conversation
 * only, closed = archived). Body: { status: "active" | "handed_off" | "closed", resolved?: boolean }
 *
 * { status: "handed_off", resolved: true } is "done, keep the bot off": the
 * bot stays silent, and attention_cleared_at records that nobody needs to
 * act until the customer writes again (security/chatbot_attention_cleared.sql).
 * Every other change clears it, so a manual "needs a person" always flags.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });
  }

  const { id } = await params;
  const body = await req.json().catch(() => null);
  const status = body?.status;

  if (!["active", "handed_off", "closed"].includes(status)) {
    return NextResponse.json({ error: "status must be active, handed_off, or closed" }, { status: 400 });
  }

  const resolved = body?.resolved === true;
  if (resolved && status !== "handed_off") {
    return NextResponse.json({ error: "resolved is only valid with status handed_off" }, { status: 400 });
  }

  try {
    await updateConversationStatus(id, status);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  // Separate from the status write on purpose: the status is what silences
  // or wakes the bot, and must land even if this bookkeeping fails.
  const { error: clearError } = await supabaseAdmin
    .from("chatbot_conversations")
    .update({ attention_cleared_at: resolved ? new Date().toISOString() : null })
    .eq("id", id);
  if (clearError) {
    return NextResponse.json(
      { error: `Status changed, but the resolved mark failed: ${clearError.message}` },
      { status: 500 }
    );
  }
  return NextResponse.json({ status: "ok" });
}
