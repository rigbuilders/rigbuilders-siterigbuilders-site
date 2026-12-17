import { supabaseAdmin } from "@/lib/supabaseAdmin";

/**
 * The 24-hour customer service window (WhatsApp, and Meta's equivalent
 * standard-messaging window on Messenger and Instagram).
 *
 * Meta refuses free-form messages to anyone whose last inbound message is more
 * than 24 hours old; only an approved, billed Message Template can go out
 * after that. In the browser dashboard a refused send was a visible red
 * error. On the Android console a send that fails as unreadable Graph noise
 * is a customer who thinks they were ignored, so the reply route checks the
 * window first and reports it as a machine-readable code the app can act on.
 */

export const OUTSIDE_WINDOW_CODE = "outside_24h_window";

const WINDOW_MS = 24 * 60 * 60 * 1000;

// Channels Meta enforces a window on. The website widget has no such rule.
const WINDOWED_CHANNELS = new Set(["whatsapp", "messenger", "instagram"]);

export interface WindowState {
  open: boolean;
  /** ISO time of the customer's newest message, or null if none was found. */
  lastInboundAt: string | null;
}

/**
 * Reads the newest customer message and decides whether a free-form reply is
 * still allowed. Fails open: if the lookup errors, or there's no inbound
 * message on record, we let the send go ahead and rely on Meta's own refusal
 * (caught by isOutsideWindowError) rather than blocking a reply we can't
 * prove is out of window.
 */
export async function getReplyWindow(conversationId: string, channel: string): Promise<WindowState> {
  if (!WINDOWED_CHANNELS.has(channel)) return { open: true, lastInboundAt: null };

  const { data, error } = await supabaseAdmin
    .from("chatbot_messages")
    .select("created_at")
    .eq("conversation_id", conversationId)
    .eq("role", "user")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ created_at: string }>();

  if (error || !data) return { open: true, lastInboundAt: null };

  const age = Date.now() - new Date(data.created_at).getTime();
  return { open: age < WINDOW_MS, lastInboundAt: data.created_at };
}

/**
 * Recognises Meta's own out-of-window refusal in the error thrown by
 * postToGraphApi (which embeds the Graph response body in the message).
 * Catches the cases where our clock and Meta's disagree, or an inbound
 * message never reached our database.
 *
 * - WhatsApp: error code 131047 ("Re-engagement message")
 * - Messenger / Instagram: code 10, subcode 2018278 ("outside of allowed window")
 */
export function isOutsideWindowError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /"code"\s*:\s*131047\b/.test(msg) ||
    /"error_subcode"\s*:\s*2018278\b/.test(msg) ||
    /outside of allowed window/i.test(msg)
  );
}

export function outsideWindowMessage(lastInboundAt: string | null): string {
  if (!lastInboundAt) {
    return "The customer's 24-hour reply window has closed. Only an approved message template can be sent.";
  }
  const hours = Math.floor((Date.now() - new Date(lastInboundAt).getTime()) / 3_600_000);
  return `The customer last wrote ${hours}h ago, so the 24-hour reply window has closed. Only an approved message template can be sent.`;
}
