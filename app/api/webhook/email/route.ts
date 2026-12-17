import { NextRequest, NextResponse, after } from "next/server";
import { timingSafeEqual } from "crypto";
import { Resend } from "resend";
import { handleMessage } from "@/lib/chatbot/orchestrator";
import { notifyTelegramOpsFailure } from "@/lib/chatbot/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/webhook/email — Hostinger Agentic Mail webhook.
 *
 * Hostinger pushes a JSON event the moment mail lands in the mailbox, so
 * there's no polling, no local n8n and no machine that has to stay awake.
 * Everything downstream — catalogue lookup, categorisation, the distributor
 * loop, PDF generation — is the same code the other channels use.
 *
 * Observed payload (from a Test delivery):
 *   {
 *     "id": "...", "event": "message.received", "timestamp": "...",
 *     "data": {
 *       "mailboxAddress": "info@rigbuilders.in",
 *       "messageId": "<...@mail.gmail.com>",
 *       "inReplyTo": "", "references": [],
 *       "subject": "...", "from": "sender@example.com",
 *       "to": ["info@rigbuilders.in"], "cc": [],
 *       "date": "Wed, 25 Nov 2026 17:07:15 +0000",
 *       "plainBody": "...", "htmlBody": "", "bodyUrl": "",
 *       "attachments": []
 *     }
 *   }
 *
 * Auth: Hostinger sends the webhook secret as `Authorization: Bearer <secret>`
 * rather than a request signature, so verification is a constant-time
 * comparison against EMAIL_WEBHOOK_SECRET.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * WHY THIS ACKNOWLEDGES BEFORE IT WORKS
 *
 * The first version did everything — orchestrator, LLM call, Resend send —
 * and only then returned 200. That took tens of seconds. Hostinger waits
 * about a second.
 *
 * Result: every single delivery from the day it was switched on was marked
 * "Fail", with durations clustered at ~1000ms and the error "0 — your
 * endpoint didn't respond". Not a 403, not a 500: no response at all, because
 * we were still thinking. Hostinger eventually stopped attempting delivery
 * altogether while the toggle still read Active, so mail arrived in the
 * mailbox for three weeks with nothing even being tried.
 *
 * So: validate, acknowledge, and do the work in `after()`. A webhook handler
 * answers the sender first and works second — always.
 *
 * THE COST, AND WHAT PAYS FOR IT: once we return 200 before the work is done,
 * Hostinger will never redeliver. A crash in the background is a customer who
 * is never answered and no record anywhere. That is why every failure path
 * below ends in notifyTelegramOpsFailure() — it is the only retry mechanism
 * left, and it is a human one.
 */

interface HostingerEvent {
  id?: string;
  event?: string;
  data?: {
    mailboxAddress?: string;
    messageId?: string;
    inReplyTo?: string;
    subject?: string;
    from?: string;
    to?: string[];
    date?: string;
    plainBody?: string;
    htmlBody?: string;
    bodyUrl?: string;
    attachments?: unknown[];
  };
  /** Fields the backlog tooling adds; absent on live webhooks. */
  backfill?: boolean;
  dryRun?: boolean;
}

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

const APOLOGY_AFTER_DAYS = 7;
const BACKLOG_APOLOGY =
  "Apologies for the delayed reply — your message sat unanswered longer than it should have, and we're sorry about that.";

/** Constant-time compare, so a wrong token can't be guessed by timing. */
function secretMatches(header: string | null): boolean {
  const expected = process.env.EMAIL_WEBHOOK_SECRET;
  if (!expected || !header) return false;

  const supplied = header.startsWith("Bearer ") ? header.slice(7) : header;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** "Name <a@b.com>" -> "a@b.com". The address is the stable identity. */
function extractAddress(from: string): string | null {
  const angled = from.match(/<([^>]+)>/);
  const candidate = (angled ? angled[1] : from).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : null;
}

function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

/**
 * Removes the quoted thread below a reply.
 *
 * Without this the assistant reads the last five exchanges appended to the
 * new message and answers whichever part it finds most interesting — usually
 * not the one the customer just wrote.
 */
function stripQuotedReply(body: string): string {
  let text = body;
  const markers = [
    /^On .+ wrote:$/m,
    /^-{2,}\s*Original Message\s*-{2,}/im,
    /^_{5,}$/m,
    /^From: .+$/m,
    /^Sent from my /m,
    /^Get Outlook for /m,
  ];
  for (const marker of markers) {
    const match = text.match(marker);
    if (match?.index !== undefined) text = text.slice(0, match.index);
  }
  return text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

function daysSince(value: string | undefined): number | null {
  if (!value) return null;
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return null;
  return (Date.now() - then) / 86_400_000;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Discovery mode, for inspecting a new payload shape. Sensitive headers are
  // redacted — the first version of this logged the bearer token in full,
  // which put the webhook secret into the log.
  if (process.env.EMAIL_WEBHOOK_DEBUG === "true") {
    const raw = await req.text().catch(() => "");
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      const sensitive = /authorization|cookie|signature|token|secret/i.test(key);
      headers[key] = sensitive ? "[redacted]" : value.slice(0, 80);
    });
    console.log(`[webhook:email] DISCOVERY headers: ${JSON.stringify(headers, null, 2)}`);
    console.log(`[webhook:email] DISCOVERY body: ${raw.slice(0, 4000)}`);
    return NextResponse.json({ status: "ok", discovery: true });
  }

  if (!secretMatches(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const payload = (await req.json().catch(() => null)) as HostingerEvent | null;
  const data = payload?.data;

  // Only new mail is actionable. Other mailbox events (moves, deletes) are
  // acknowledged so Hostinger doesn't retry or pause the webhook for them.
  if (payload?.event && payload.event !== "message.received") {
    return NextResponse.json({ status: "ignored", event: payload.event });
  }

  const address = data?.from ? extractAddress(data.from) : null;
  if (!address) return NextResponse.json({ error: "from is required" }, { status: 400 });

  // Our own outbound mail arriving back would otherwise be treated as a
  // customer enquiry and answered, which loops.
  if (address.endsWith("@rigbuilders.in")) {
    return NextResponse.json({ status: "ignored", reason: "own domain" });
  }

  // Hostinger offers bodyUrl instead of an inline body for large messages.
  // Fetching it needs a Mail API token, so for now a message with no inline
  // body is handed to a person rather than answered from the subject alone.
  let body = data?.plainBody?.trim() || "";
  if (!body && data?.htmlBody) body = htmlToText(data.htmlBody);
  body = stripQuotedReply(body);

  if (!body) {
    console.error(
      `[webhook:email] no inline body from ${address}${data?.bodyUrl ? " (bodyUrl present — needs Mail API fetch)" : ""}`
    );
    // A real enquiry that we cannot read is still a real enquiry. It used to
    // end here as a log line nobody reads, which is indistinguishable from
    // never having arrived.
    after(() =>
      notifyTelegramOpsFailure({
        what: "Email arrived that we could not read",
        context: `${address} — "${data?.subject?.trim() ?? "(no subject)"}"`,
        detail: data?.bodyUrl
          ? "The body was too large to inline, so Hostinger sent a bodyUrl we can't fetch yet. Open the mailbox and reply by hand."
          : "The message had no plain-text or HTML body. Open the mailbox and reply by hand.",
      }).catch(() => {})
    );
    return NextResponse.json({ status: "ok", replied: false, reason: "no body" });
  }

  // Subject usually carries the actual ask while the body is pleasantries,
  // so both go to the assistant.
  const subject = data?.subject?.trim();
  const text = subject && !body.startsWith(subject) ? `${subject}\n\n${body}` : body;

  // A dry run is a human at a terminal waiting to read the preview, not
  // Hostinger waiting to be acknowledged — so it stays synchronous. It is
  // also the only way to exercise the whole pipeline without mailing a
  // customer, which makes it the right thing to run after any change here.
  if (payload?.dryRun) {
    try {
      const result = await buildReply({ address, text, messageId: data?.messageId, date: data?.date });
      return NextResponse.json({
        status: "ok",
        dryRun: true,
        wouldSendTo: address,
        ...result,
      });
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 500 });
    }
  }

  // Acknowledge now; think afterwards. See the header comment.
  after(async () => {
    try {
      const { reply, outgoing, apologyAdded } = await buildReply({
        address,
        text,
        messageId: data?.messageId,
        date: data?.date,
      });

      // null means spam, excluded, or a human already owns this thread. The
      // message is still recorded in the inbox; there is simply nothing to
      // send, and that is a correct outcome rather than a failure.
      if (!reply || !outgoing) return;

      const sent = await sendEmailReply({
        to: address,
        subject: subject
          ? subject.toLowerCase().startsWith("re:")
            ? subject
            : `Re: ${subject}`
          : "Your Rig Builders enquiry",
        text: outgoing,
        inReplyTo: data?.messageId,
        attachmentUrl: reply.media?.url,
      });

      if (!sent) {
        await notifyTelegramOpsFailure({
          what: "Email reply was composed but not sent",
          context: `${address} — "${subject ?? "(no subject)"}"`,
          detail:
            "The assistant produced a reply and Resend refused it. The customer is still waiting. " +
            "Check the Resend dashboard, then reply by hand from the admin inbox.",
        });
        return;
      }

      console.log(`[webhook:email] replied to ${address}${apologyAdded ? " (with apology)" : ""}`);
    } catch (err) {
      console.error(`[webhook:email] background processing failed for ${address}: ${(err as Error).message}`);
      await notifyTelegramOpsFailure({
        what: "Email could not be processed",
        context: `${address} — "${subject ?? "(no subject)"}"`,
        detail: `${(err as Error).message}\n\nHostinger has already been told we accepted this, so it will not be sent again.`,
      }).catch(() => {});
    }
  });

  return NextResponse.json({ status: "accepted" });
}

/**
 * Runs the enquiry through the normal pipeline and applies the backlog
 * apology. Shared by the live path and the dry run so the preview a human
 * reads is produced by exactly the code that would have mailed it.
 */
async function buildReply(params: {
  address: string;
  text: string;
  messageId?: string;
  date?: string;
}): Promise<{
  reply: Awaited<ReturnType<typeof handleMessage>>;
  outgoing: string | null;
  apologyAdded: boolean;
  ageDays: number | null;
  preview?: string;
}> {
  const reply = await handleMessage({
    channel: "email",
    externalUserId: params.address,
    text: params.text,
    timestamp: Date.now(),
    messageId: params.messageId,
  });

  const age = daysSince(params.date);
  const ageDays = age !== null ? Math.round(age) : null;

  if (!reply) return { reply, outgoing: null, apologyAdded: false, ageDays };

  const overdue = age !== null && age >= APOLOGY_AFTER_DAYS;
  const outgoing = overdue ? `${BACKLOG_APOLOGY}\n\n${reply.text}` : reply.text;

  return { reply, outgoing, apologyAdded: overdue, ageDays, preview: outgoing.slice(0, 500) };
}

async function sendEmailReply(params: {
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  attachmentUrl?: string;
}): Promise<boolean> {
  if (!resend) {
    console.error("[webhook:email] RESEND_API_KEY not set — reply not sent");
    return false;
  }

  try {
    // Threading headers so the reply joins the customer's existing thread
    // instead of starting a new one they have to connect themselves.
    const headers = params.inReplyTo
      ? { "In-Reply-To": params.inReplyTo, References: params.inReplyTo }
      : undefined;

    const attachments = params.attachmentUrl
      ? [{ filename: "RigBuilders-Quotation.pdf", path: params.attachmentUrl }]
      : undefined;

    await resend.emails.send({
      from: "Rig Builders <info@rigbuilders.in>",
      to: params.to,
      subject: params.subject,
      text: params.text,
      ...(headers ? { headers } : {}),
      ...(attachments ? { attachments } : {}),
    });
    return true;
  } catch (err) {
    console.error(`[webhook:email] send failed: ${(err as Error).message}`);
    return false;
  }
}

/** Liveness check — confirms the endpoint is deployed and configured. */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    ok: true,
    configured: Boolean(process.env.EMAIL_WEBHOOK_SECRET && resend),
    debugMode: process.env.EMAIL_WEBHOOK_DEBUG === "true",
  });
}
