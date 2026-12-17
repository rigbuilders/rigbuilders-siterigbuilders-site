import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { appendMessage, updateConversationStatus } from "@/lib/chatbot/conversation-store";
import { whatsappAdapter } from "@/lib/chatbot/adapters/whatsapp";
import { messengerAdapter } from "@/lib/chatbot/adapters/messenger";
import { instagramAdapter } from "@/lib/chatbot/adapters/instagram";
import {
  getReplyWindow,
  isOutsideWindowError,
  outsideWindowMessage,
  OUTSIDE_WINDOW_CODE,
} from "@/lib/chatbot/reply-window";
import type { ChannelAdapter } from "@/lib/chatbot/types";

export const dynamic = "force-dynamic";

const ADAPTERS: Record<string, ChannelAdapter> = {
  whatsapp: whatsappAdapter,
  messenger: messengerAdapter,
  instagram: instagramAdapter,
};

// Same rule as the Android app: any client-generated id is fine as long as
// it's unique per reply. Bounded so the column can't be used as a dump.
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

type Claim = "claimed" | "already_sent" | "in_flight";

/**
 * Claims clientId for this send, or reports what happened to an earlier
 * attempt that used it. The primary-key insert is the lock: two concurrent
 * retries can't both get "claimed". A previously failed attempt can be
 * reclaimed, since Meta refused it and the customer received nothing.
 */
async function claimClientId(clientId: string, conversationId: string): Promise<Claim> {
  const { error } = await supabaseAdmin
    .from("chatbot_reply_dedupe")
    .insert({ client_id: clientId, conversation_id: conversationId, status: "sending" });

  if (!error) return "claimed";
  if (error.code !== "23505") throw new Error(`Dedupe claim failed: ${error.message}`);

  const { data: retaken } = await supabaseAdmin
    .from("chatbot_reply_dedupe")
    .update({ status: "sending", updated_at: new Date().toISOString() })
    .eq("client_id", clientId)
    .eq("status", "failed")
    .select("client_id");
  if (retaken && retaken.length > 0) return "claimed";

  const { data: existing } = await supabaseAdmin
    .from("chatbot_reply_dedupe")
    .select("status")
    .eq("client_id", clientId)
    .maybeSingle<{ status: string }>();
  return existing?.status === "sent" ? "already_sent" : "in_flight";
}

async function markClaim(clientId: string | null, status: "sent" | "failed"): Promise<void> {
  if (!clientId) return;
  try {
    await supabaseAdmin
      .from("chatbot_reply_dedupe")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("client_id", clientId);
  } catch (err) {
    // Bookkeeping only. A stale "sending" row makes a retry answer
    // in_flight, which the app shows as "check before resending": safe.
    console.error(`[chatbot:reply] failed to mark ${clientId} ${status}: ${(err as Error).message}`);
  }
}

/**
 * POST /api/admin/chatbot/conversations/:id/reply — a human sends a manual
 * message from the admin inbox or the Android console. Sends via the same
 * Graph API the bot uses, records it (role: assistant, provider: "human" so
 * it's visually distinguishable from LLM replies), and automatically marks the
 * conversation handed_off so the bot doesn't also jump in right after.
 *
 * Body: { text, clientId? }. clientId makes retries safe: a repeated id is
 * answered from the first attempt's outcome and never sent twice.
 *
 * Errors are { error, code? }. Codes the console acts on:
 *   outside_24h_window — Meta will refuse a free-form message (422)
 *   in_flight          — an earlier attempt with this clientId never
 *                        confirmed; it may or may not have arrived (409)
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });
  }

  const { id } = await params;
  const body = await req.json().catch(() => null);
  const text: string | undefined = body?.text;
  const rawClientId: unknown = body?.clientId;

  if (!text || !text.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }
  if (rawClientId !== undefined && (typeof rawClientId !== "string" || !CLIENT_ID_RE.test(rawClientId))) {
    return NextResponse.json({ error: "clientId must be 8-64 characters of A-Z a-z 0-9 _ -" }, { status: 400 });
  }
  const clientId = (rawClientId as string | undefined) ?? null;

  const { data: conversation, error: convError } = await supabaseAdmin
    .from("chatbot_conversations")
    .select(`id, channel, chatbot_users ( channel_identities )`)
    .eq("id", id)
    .maybeSingle<{
      id: string;
      channel: string;
      chatbot_users: { channel_identities: Record<string, string> } | null;
    }>();

  if (convError) {
    return NextResponse.json({ error: convError.message }, { status: 500 });
  }
  if (!conversation) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  // Check the window before claiming, so an out-of-window attempt leaves no
  // dedupe row behind and the same clientId stays usable.
  const replyWindow = await getReplyWindow(id, conversation.channel);
  if (!replyWindow.open) {
    return NextResponse.json(
      { error: outsideWindowMessage(replyWindow.lastInboundAt), code: OUTSIDE_WINDOW_CODE, lastInboundAt: replyWindow.lastInboundAt },
      { status: 422 }
    );
  }

  if (clientId) {
    try {
      const claim = await claimClientId(clientId, id);
      if (claim === "already_sent") {
        return NextResponse.json({ status: "ok", duplicate: true });
      }
      if (claim === "in_flight") {
        return NextResponse.json(
          {
            error: "An earlier attempt of this reply never confirmed. Check the thread before sending again.",
            code: "in_flight",
          },
          { status: 409 }
        );
      }
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 500 });
    }
  }

  // The website channel has no push API to send through — there's no persistent
  // connection to a browser tab the way there is a phone number/page ID for the
  // Meta channels. The widget instead polls /api/chatbot/website/thread and
  // picks up this message the same way it would any other new message.
  if (conversation.channel === "website") {
    try {
      await appendMessage(id, "assistant", text, "human");
      await markClaim(clientId, "sent");
      await updateConversationStatus(id, "handed_off");
      return NextResponse.json({ status: "ok" });
    } catch (err) {
      await markClaim(clientId, "failed");
      return NextResponse.json({ error: (err as Error).message }, { status: 500 });
    }
  }

  const adapter = ADAPTERS[conversation.channel];
  const externalUserId = conversation.chatbot_users?.channel_identities?.[conversation.channel];

  if (!adapter || !externalUserId) {
    await markClaim(clientId, "failed");
    return NextResponse.json(
      { error: `Cannot send: unknown channel or missing external user id (${conversation.channel})` },
      { status: 400 }
    );
  }

  try {
    await adapter.sendReply(externalUserId, text);
  } catch (err) {
    await markClaim(clientId, "failed");
    if (isOutsideWindowError(err)) {
      return NextResponse.json(
        { error: outsideWindowMessage(replyWindow.lastInboundAt), code: OUTSIDE_WINDOW_CODE, lastInboundAt: replyWindow.lastInboundAt },
        { status: 422 }
      );
    }
    return NextResponse.json({ error: (err as Error).message, code: "send_failed" }, { status: 502 });
  }

  // From here the customer HAS the message. Mark the claim first, so a
  // failure below can never lead a retry to send it again.
  await markClaim(clientId, "sent");

  try {
    await appendMessage(id, "assistant", text, "human");
    await updateConversationStatus(id, "handed_off");
    return NextResponse.json({ status: "ok" });
  } catch (err) {
    // Delivered but not recorded. Report success with a warning rather than
    // an error: an error would invite a resend of a message already received.
    console.error(`[chatbot:reply] sent to ${conversation.channel} but failed to record: ${(err as Error).message}`);
    return NextResponse.json({ status: "ok", warning: "Sent, but not saved to the thread." });
  }
}
