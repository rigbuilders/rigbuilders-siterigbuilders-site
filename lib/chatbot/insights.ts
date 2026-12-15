import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { generateReply } from "./llm/router";

/**
 * Reads back what the bot has actually been doing, across every channel, and
 * turns it into things worth changing.
 *
 * Two halves, deliberately separated:
 *
 *   1. METRICS, computed from the database. These are facts — "41% of
 *      product questions ended in a handoff" is true or it isn't, and it
 *      doesn't cost a model call to find out.
 *   2. RECOMMENDATIONS, from one LLM pass over the worst transcripts. These
 *      are opinions, and they're presented as such.
 *
 * The metrics matter more. A number like "the catalogue lookup found nothing
 * in 38% of product questions" points at a fix no amount of prompt-tuning
 * would have found, and it's exactly the class of problem that went unnoticed
 * for weeks before.
 *
 * The signal comes free: every assistant message already records WHICH path
 * produced it in `provider` — a model name, "handoff", "menu", "none",
 * "human", "category:donation" and so on. No new logging needed.
 */

export interface ChannelStats {
  channel: string;
  conversations: number;
  customerMessages: number;
  botReplies: number;
  handoffs: number;
  /** Both LLM providers failed — the apology nobody wants to send. */
  failures: number;
  menuFallbacks: number;
  humanReplies: number;
}

export interface InsightMetrics {
  days: number;
  generatedAt: string;
  totals: {
    conversations: number;
    customerMessages: number;
    botReplies: number;
  };
  byChannel: ChannelStats[];
  /** Share of conversations that ended with a person taking over. */
  handoffRate: number;
  /** Share of bot replies that were the "having trouble" apology. */
  failureRate: number;
  /** Share of replies that opened the menu because nothing else fit. */
  menuFallbackRate: number;
  /** Customer spoke last and never got an answer. The silent losses. */
  unanswered: number;
  /** How a reply was produced, counted. Shows which paths carry the load. */
  providerBreakdown: Record<string, number>;
  /** Categories assigned, when the categoriser is running. */
  categoryBreakdown: Record<string, number>;
  averageMessagesPerConversation: number;
}

interface MessageRow {
  conversation_id: string;
  role: string;
  content: string;
  provider: string | null;
  created_at: string;
}

interface ConversationRow {
  id: string;
  channel: string;
  status: string;
  created_at: string;
}

/** Replies the bot sends when it has genuinely failed, not merely deflected. */
const FAILURE_MARKERS = [
  "having trouble getting you an answer",
  "couldn't put a reply together",
  "something went wrong on our end",
  "live chat isn't configured",
];

function isFailureReply(content: string, provider: string | null): boolean {
  if (provider === "none") return true;
  const lower = content.toLowerCase();
  return FAILURE_MARKERS.some((marker) => lower.includes(marker));
}

export async function gatherMetrics(days = 30): Promise<InsightMetrics | null> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  try {
    const [{ data: convs, error: convError }, { data: msgs, error: msgError }] = await Promise.all([
      supabaseAdmin
        .from("chatbot_conversations")
        .select("id, channel, status, created_at")
        .gte("created_at", since),
      supabaseAdmin
        .from("chatbot_messages")
        .select("conversation_id, role, content, provider, created_at")
        .gte("created_at", since)
        .order("created_at", { ascending: true }),
    ]);

    if (convError || msgError) {
      console.error(`[chatbot:insights] load failed: ${convError?.message ?? msgError?.message}`);
      return null;
    }

    const conversations = (convs ?? []) as ConversationRow[];
    const messages = (msgs ?? []) as MessageRow[];
    const channelOf = new Map(conversations.map((c) => [c.id, c.channel]));

    const stats = new Map<string, ChannelStats>();
    const ensure = (channel: string): ChannelStats => {
      if (!stats.has(channel)) {
        stats.set(channel, {
          channel,
          conversations: 0,
          customerMessages: 0,
          botReplies: 0,
          handoffs: 0,
          failures: 0,
          menuFallbacks: 0,
          humanReplies: 0,
        });
      }
      return stats.get(channel) as ChannelStats;
    };

    for (const conversation of conversations) ensure(conversation.channel).conversations += 1;

    const providerBreakdown: Record<string, number> = {};
    const categoryBreakdown: Record<string, number> = {};
    let botReplies = 0;
    let customerMessages = 0;
    let failures = 0;
    let menuFallbacks = 0;

    // Last message per conversation, to find the ones left hanging.
    const lastRole = new Map<string, string>();

    for (const message of messages) {
      const channel = channelOf.get(message.conversation_id);
      if (!channel) continue; // conversation outside the window
      const bucket = ensure(channel);
      lastRole.set(message.conversation_id, message.role);

      if (message.role === "user") {
        customerMessages += 1;
        bucket.customerMessages += 1;
        continue;
      }

      botReplies += 1;
      bucket.botReplies += 1;

      const provider = message.provider ?? "unknown";
      providerBreakdown[provider] = (providerBreakdown[provider] ?? 0) + 1;

      if (provider.startsWith("category:")) {
        const key = provider.slice("category:".length);
        categoryBreakdown[key] = (categoryBreakdown[key] ?? 0) + 1;
      }

      if (provider === "human") bucket.humanReplies += 1;
      if (provider === "handoff") bucket.handoffs += 1;
      if (provider === "menu") {
        menuFallbacks += 1;
        bucket.menuFallbacks += 1;
      }
      if (isFailureReply(message.content, message.provider)) {
        failures += 1;
        bucket.failures += 1;
      }
    }

    // A conversation whose last message came from the customer is one nobody
    // answered. On a bot that replies to everything, this should be near zero
    // — anything else means replies are being dropped somewhere.
    let unanswered = 0;
    for (const [, role] of lastRole) if (role === "user") unanswered += 1;

    const handedOff = conversations.filter((c) => c.status === "handed_off").length;

    return {
      days,
      generatedAt: new Date().toISOString(),
      totals: { conversations: conversations.length, customerMessages, botReplies },
      byChannel: [...stats.values()].sort((a, b) => b.conversations - a.conversations),
      handoffRate: conversations.length ? handedOff / conversations.length : 0,
      failureRate: botReplies ? failures / botReplies : 0,
      menuFallbackRate: botReplies ? menuFallbacks / botReplies : 0,
      unanswered,
      providerBreakdown,
      categoryBreakdown,
      averageMessagesPerConversation: conversations.length
        ? (customerMessages + botReplies) / conversations.length
        : 0,
    };
  } catch (err) {
    console.error(`[chatbot:insights] metrics threw: ${(err as Error).message}`);
    return null;
  }
}

export interface ProblemTranscript {
  conversationId: string;
  channel: string;
  reason: string;
  transcript: string;
}

/**
 * The conversations worth reading — ones that failed, escalated, or ran long
 * enough to suggest the bot was going in circles.
 *
 * Reading a sample of these is how qualitative problems surface. The "asked
 * the customer for their phone number four times" bug was invisible in any
 * aggregate and obvious in one transcript.
 */
export async function findProblemConversations(days = 30, limit = 15): Promise<ProblemTranscript[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  try {
    const { data: convs } = await supabaseAdmin
      .from("chatbot_conversations")
      .select("id, channel, status, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(300);

    const conversations = (convs ?? []) as ConversationRow[];
    if (conversations.length === 0) return [];

    const { data: msgs } = await supabaseAdmin
      .from("chatbot_messages")
      .select("conversation_id, role, content, provider, created_at")
      .in("conversation_id", conversations.map((c) => c.id))
      .order("created_at", { ascending: true });

    const byConversation = new Map<string, MessageRow[]>();
    for (const message of (msgs ?? []) as MessageRow[]) {
      const list = byConversation.get(message.conversation_id) ?? [];
      list.push(message);
      byConversation.set(message.conversation_id, list);
    }

    const problems: ProblemTranscript[] = [];

    for (const conversation of conversations) {
      const thread = byConversation.get(conversation.id) ?? [];
      if (thread.length < 2) continue;

      const reasons: string[] = [];
      if (thread.some((m) => isFailureReply(m.content, m.provider))) reasons.push("bot failed to answer");
      if (conversation.status === "handed_off") reasons.push("escalated to a human");
      if (thread.filter((m) => m.provider === "menu").length >= 2) reasons.push("menu shown repeatedly");
      if (thread[thread.length - 1].role === "user") reasons.push("customer left unanswered");
      if (thread.length >= 12) reasons.push("unusually long");

      if (reasons.length === 0) continue;

      problems.push({
        conversationId: conversation.id,
        channel: conversation.channel,
        reason: reasons.join(", "),
        transcript: thread
          .map((m) => `${m.role === "user" ? "Customer" : `Bot(${m.provider ?? "?"})`}: ${m.content.slice(0, 400)}`)
          .join("\n"),
      });

      if (problems.length >= limit) break;
    }

    return problems;
  } catch (err) {
    console.error(`[chatbot:insights] problem scan threw: ${(err as Error).message}`);
    return [];
  }
}

const REVIEW_PROMPT = `You review conversation logs from the AI assistant of Rig Builders, a custom PC builder in India, and say what should change.

You'll get aggregate metrics and a sample of conversations that went badly.

Write 3 to 6 recommendations. For each: what the problem is, the evidence you saw, and the specific change. Order them by how much customer impact fixing them would have.

Rules:
- Point at evidence. "Three conversations asked about parts the catalogue didn't return" beats "improve product matching".
- Be concrete about the change: a prompt rule to add, a product to list, a menu option to create, a category to split.
- Distinguish a DATA problem (a product that isn't published) from a PROMPT problem (the model answering badly) from a FLOW problem (the customer getting stuck). They need different fixes and get confused constantly.
- If the sample doesn't support a recommendation, say the data is too thin rather than inventing one.
- Plain prose. No markdown headings, no bullet characters, no emoji. Number each recommendation.`;

export async function generateRecommendations(
  metrics: InsightMetrics,
  problems: ProblemTranscript[]
): Promise<string | null> {
  if (problems.length === 0 && metrics.totals.conversations === 0) return null;

  const summary = [
    `Window: last ${metrics.days} days`,
    `Conversations: ${metrics.totals.conversations}, customer messages: ${metrics.totals.customerMessages}, bot replies: ${metrics.totals.botReplies}`,
    `Handoff rate: ${(metrics.handoffRate * 100).toFixed(1)}%`,
    `Reply-failure rate: ${(metrics.failureRate * 100).toFixed(1)}%`,
    `Menu-fallback rate: ${(metrics.menuFallbackRate * 100).toFixed(1)}%`,
    `Conversations left unanswered: ${metrics.unanswered}`,
    `Average messages per conversation: ${metrics.averageMessagesPerConversation.toFixed(1)}`,
    `Reply sources: ${JSON.stringify(metrics.providerBreakdown)}`,
    `Categories: ${JSON.stringify(metrics.categoryBreakdown)}`,
    `By channel: ${JSON.stringify(metrics.byChannel)}`,
  ].join("\n");

  const transcripts = problems
    .map((p, i) => `--- Conversation ${i + 1} (${p.channel}; flagged: ${p.reason}) ---\n${p.transcript}`)
    .join("\n\n");

  try {
    const { text } = await generateReply(REVIEW_PROMPT, [], `METRICS\n${summary}\n\nSAMPLE\n${transcripts}`);
    return text.trim();
  } catch (err) {
    console.error(`[chatbot:insights] recommendations failed: ${(err as Error).message}`);
    return null;
  }
}
