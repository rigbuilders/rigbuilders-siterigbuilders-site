import { NextRequest } from "next/server";
import { handleWebsiteMessage } from "@/lib/chatbot/website-stream";
import { rateLimit, clientIp, tooMany } from "@/lib/security/ratelimit";

export const dynamic = "force-dynamic";

const MAX_MESSAGE_LENGTH = 2000;

/**
 * POST /api/chatbot/website — the live chat widget's send endpoint. Public
 * (no admin auth — this is the customer-facing chat), scoped only by a
 * client-generated visitorId (see ChatWidget.tsx). Streams the reply back as
 * plain text chunks; handleWebsiteMessage never throws, so this route never
 * has to translate an error into a broken stream.
 */
export async function POST(request: NextRequest): Promise<Response> {
  let body: { visitorId?: unknown; message?: unknown };
  try {
    body = await request.json();
  } catch {
    return new Response("Invalid request body", { status: 400 });
  }

  const visitorId = typeof body.visitorId === "string" ? body.visitorId.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";

  if (!visitorId || !message) {
    return new Response("visitorId and message are required", { status: 400 });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return new Response(`Message too long (max ${MAX_MESSAGE_LENGTH} characters)`, { status: 400 });
  }

  // Abuse / cost guard: this endpoint is public and spends LLM tokens, so cap it
  // both per visitor and per IP (a bot can rotate visitorIds, not its IP easily).
  // ~20 msgs/min per visitor, ~40/min per IP. No-op until Upstash is configured.
  const ip = clientIp(request);
  const [byVisitor, byIp] = await Promise.all([
    rateLimit(`chat:v:${visitorId}`, 20, 60),
    rateLimit(`chat:ip:${ip}`, 40, 60),
  ]);
  if (!byVisitor.success || !byIp.success) {
    return tooMany("You're sending messages too quickly. Please wait a moment.");
  }

  const stream = await handleWebsiteMessage(visitorId, message);

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
