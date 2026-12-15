import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/admin/chatbot/export?token=<META_VERIFY_TOKEN>&days=30
 *
 * Dumps conversations across every channel as plain-text transcripts, so they
 * can be read and analysed offline — looking for patterns the aggregate
 * metrics on /admin/chatbot/insights can't show. Most real problems in this
 * system were found by reading a transcript, not a number.
 *
 * Gated on META_VERIFY_TOKEN rather than a session, specifically so it can be
 * fetched from a terminal in one command and saved to a file.
 *
 * PRIVACY: the output contains real customer messages — names, phone numbers,
 * addresses have all appeared in these threads. Save it only to the
 * gitignored `chat-exports/` folder. `&redact=1` masks contact details if the
 * file needs to go anywhere less private.
 *
 * Options:
 *   days=30        window (max 365)
 *   redact=1       mask phone numbers and email addresses
 *   channel=email  limit to one channel
 *   problems=1     only conversations worth reading (failed, escalated,
 *                  abandoned, or unusually long)
 */

interface ConversationRow {
  id: string;
  channel: string;
  status: string;
  created_at: string;
  chatbot_users: { channel_identities: Record<string, string> } | null;
}

interface MessageRow {
  conversation_id: string;
  role: string;
  content: string;
  provider: string | null;
  created_at: string;
}

const FAILURE_MARKERS = [
  "having trouble getting you an answer",
  "couldn't put a reply together",
  "something went wrong on our end",
  "live chat isn't configured",
];

function redactText(text: string): string {
  return text
    .replace(/\b(?:\+?91[-\s]?)?[6-9]\d{9}\b/g, "[phone]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]");
}

function timestamp(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const expected = process.env.META_VERIFY_TOKEN;
  if (!expected || req.nextUrl.searchParams.get("token") !== expected) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const params = req.nextUrl.searchParams;
  const daysParam = Number(params.get("days"));
  const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(daysParam, 365) : 30;
  const redact = params.get("redact") === "1";
  const channelFilter = params.get("channel");
  const problemsOnly = params.get("problems") === "1";

  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  try {
    let query = supabaseAdmin
      .from("chatbot_conversations")
      .select("id, channel, status, created_at, chatbot_users ( channel_identities )")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(500);

    if (channelFilter) query = query.eq("channel", channelFilter);

    const { data: convData, error: convError } = await query;
    if (convError) return new NextResponse(`Error: ${convError.message}`, { status: 500 });

    const conversations = (convData ?? []) as unknown as ConversationRow[];
    if (conversations.length === 0) {
      return new NextResponse("No conversations in this window.", {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const { data: msgData, error: msgError } = await supabaseAdmin
      .from("chatbot_messages")
      .select("conversation_id, role, content, provider, created_at")
      .in("conversation_id", conversations.map((c) => c.id))
      .order("created_at", { ascending: true });

    if (msgError) return new NextResponse(`Error: ${msgError.message}`, { status: 500 });

    const byConversation = new Map<string, MessageRow[]>();
    for (const message of (msgData ?? []) as MessageRow[]) {
      const list = byConversation.get(message.conversation_id) ?? [];
      list.push(message);
      byConversation.set(message.conversation_id, list);
    }

    const lines: string[] = [
      `# Rig Builders — conversation export`,
      ``,
      `Generated: ${timestamp(new Date().toISOString())}`,
      `Window: last ${days} days${channelFilter ? ` · channel: ${channelFilter}` : ""}`,
      `Conversations: ${conversations.length}${redact ? " · contact details redacted" : ""}`,
      ``,
      `Each reply is tagged with the path that produced it — a model name,`,
      `"handoff", "menu", "none" (both providers failed), "human", or`,
      `"category:<key>". That tag is usually what explains a bad exchange.`,
      ``,
      `---`,
      ``,
    ];

    let included = 0;

    for (const conversation of conversations) {
      const thread = byConversation.get(conversation.id) ?? [];
      if (thread.length === 0) continue;

      const flags: string[] = [];
      if (thread.some((m) => m.provider === "none" || FAILURE_MARKERS.some((f) => m.content.toLowerCase().includes(f)))) {
        flags.push("bot failed");
      }
      if (conversation.status === "handed_off") flags.push("escalated");
      if (thread.filter((m) => m.provider === "menu").length >= 2) flags.push("menu repeated");
      if (thread[thread.length - 1].role === "user") flags.push("left unanswered");
      if (thread.length >= 12) flags.push("long");

      if (problemsOnly && flags.length === 0) continue;
      included += 1;

      const customer = conversation.chatbot_users?.channel_identities?.[conversation.channel] ?? "unknown";

      lines.push(
        `## ${conversation.channel} · ${redact ? redactText(customer) : customer}`,
        `${timestamp(conversation.created_at)} · status: ${conversation.status} · ${thread.length} messages` +
          (flags.length > 0 ? ` · FLAGS: ${flags.join(", ")}` : ""),
        ``
      );

      for (const message of thread) {
        const who = message.role === "user" ? "Customer" : `Bot(${message.provider ?? "?"})`;
        const body = redact ? redactText(message.content) : message.content;
        lines.push(`**${who}:** ${body.replace(/\n/g, "\n> ")}`, ``);
      }

      lines.push(`---`, ``);
    }

    lines.splice(5, 0, `Included in this file: ${included}${problemsOnly ? " (flagged only)" : ""}`);

    return new NextResponse(lines.join("\n"), {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return new NextResponse(`Error: ${(err as Error).message}`, { status: 500 });
  }
}
