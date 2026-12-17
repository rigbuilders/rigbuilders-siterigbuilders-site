import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";

interface ConversationListRow {
  id: string;
  channel: string;
  status: string;
  updated_at: string;
  created_at: string;
  attention_cleared_at: string | null;
  chatbot_users: { display_name: string | null; channel_identities: Record<string, string> } | null;
  chatbot_messages: { content: string; role: string; created_at: string }[];
}

/**
 * GET /api/admin/chatbot/conversations — inbox list for the admin portal.
 * Returns each conversation with its user info and last message, newest first.
 * Optional ?channel=whatsapp|messenger|instagram|website filters server-side
 * (not just client-side) so the per-channel dashboards don't risk missing
 * older conversations on a quiet channel getting crowded out of the top 200
 * by a busier one.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });
  }

  const channel = req.nextUrl.searchParams.get("channel");

  let query = supabaseAdmin
    .from("chatbot_conversations")
    .select(
      `id, channel, status, updated_at, created_at, attention_cleared_at,
       chatbot_users ( display_name, channel_identities ),
       chatbot_messages ( content, role, created_at )`
    )
    .order("updated_at", { ascending: false })
    .limit(200);

  if (channel) query = query.eq("channel", channel);

  const { data, error } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const rows = (data ?? []) as unknown as ConversationListRow[];

  const conversations = rows.map((row) => {
    const sorted = [...(row.chatbot_messages ?? [])].sort((a, b) =>
      a.created_at < b.created_at ? 1 : -1
    );
    const lastMessage = sorted[0];
    // The console decides "needs a person" from this and attentionClearedAt:
    // a resolved conversation comes back the moment the customer writes again.
    const lastInbound = sorted.find((m) => m.role === "user");

    return {
      id: row.id,
      channel: row.channel,
      status: row.status,
      updatedAt: row.updated_at,
      createdAt: row.created_at,
      externalUserId: row.chatbot_users?.channel_identities?.[row.channel] ?? "unknown",
      displayName: row.chatbot_users?.display_name ?? null,
      attentionClearedAt: row.attention_cleared_at,
      lastInboundAt: lastInbound?.created_at ?? null,
      lastMessage: lastMessage
        ? { content: lastMessage.content, role: lastMessage.role, createdAt: lastMessage.created_at }
        : null,
    };
  });

  return NextResponse.json({ conversations });
}
