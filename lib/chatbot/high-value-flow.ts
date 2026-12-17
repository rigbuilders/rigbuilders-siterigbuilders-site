import { getBrief, setBrief } from "./build-brief";
import {
  CONTACT_CAPTURED_MESSAGE,
  CONTACT_REQUEST_MESSAGE,
  CONTACT_RETRY_MESSAGE,
  contactOnFileMessage,
  extractContact,
  isHighValueBudget,
} from "./high-value";
import { routeHighValueLead } from "./quote-routing";
import { notifyTelegramEscalation } from "./telegram";

/**
 * The ₹2 lakh+ path, stateful across two messages on channels where we have
 * no phone number.
 *
 * Runs BEFORE the questionnaire. At this budget the six questions are the
 * wrong move — they delay the call-back by five messages and risk the
 * customer dropping out halfway, which is what the transcripts show happening.
 * Get a number, promise a call, alert the team.
 *
 * State lives in the same conversation.build_brief blob the questionnaire
 * uses (see build-brief.ts), under keys that no question can collide with:
 * briefKey values come from the admin-editable question list, which can't
 * contain "__".
 */

/** Set while we're waiting for the customer to send a number or email. */
const AWAITING_KEY = "__awaiting_contact";
/** The budget phrase that triggered this, kept for the alert. */
const BUDGET_KEY = "__hv_budget";
/** Their original request, kept so the alert carries their own words. */
const ORIGINAL_KEY = "__hv_message";
/** How many times we've asked without getting a usable contact. */
const ASK_COUNT_KEY = "__hv_asks";

/**
 * Channels where the customer's handle IS a way to reach them, so there's
 * nothing to ask for. On WhatsApp the conversation is their mobile number;
 * on email it is their address.
 *
 * Email was missing here at first, which meant a ₹2 lakh enquiry by email got
 * a reply asking for an email address — sent to that address.
 */
const SELF_IDENTIFYING = new Set(["whatsapp", "email"]);

/** Asking a third time is nagging — hand to a person instead. */
const MAX_ASKS = 2;

export interface HighValueStep {
  text: string;
  /** True when this ended the exchange (contact captured, or given up on). */
  resolved: boolean;
}

/**
 * Returns a reply when this message belongs to the high-value path, or null
 * when it doesn't and normal handling should continue.
 *
 * Call it before the questionnaire and before any model call.
 */
export async function tryHighValueCapture(params: {
  conversationId: string;
  channel: string;
  customer: string;
  text: string;
  /**
   * Whether this message reads as a build request. Passed in rather than
   * computed here so this module doesn't import build-brief-flow, which
   * imports this one.
   */
  looksLikeBuild: boolean;
}): Promise<HighValueStep | null> {
  const { conversationId, channel, customer, text, looksLikeBuild } = params;
  const brief = (await getBrief(conversationId)) ?? {};

  // --- Second leg: we asked for a contact, this is the answer. ---
  if (brief[AWAITING_KEY]) {
    const contact = extractContact(text);
    const budget = brief[BUDGET_KEY] ?? "₹2 lakh+";
    const original = brief[ORIGINAL_KEY] ?? text;

    if (contact) {
      await setBrief(conversationId, clearHighValueKeys(brief));
      await routeHighValueLead({ channel, customer, budget, contact, originalMessage: original });
      return { text: CONTACT_CAPTURED_MESSAGE, resolved: true };
    }

    const asks = Number(brief[ASK_COUNT_KEY] ?? "1");
    if (asks >= MAX_ASKS) {
      // They've answered twice without giving a number — maybe they don't
      // want to, maybe they're typing something else entirely. Either way,
      // stop asking and put a person on it; we still know what they wanted.
      await setBrief(conversationId, clearHighValueKeys(brief));
      await routeHighValueLead({
        channel,
        customer,
        budget,
        contact: {},
        originalMessage: original,
      });
      await notifyTelegramEscalation({
        channel,
        externalUserId: customer,
        text: original,
        conversationId,
        reason: `High-value build (${budget}) — customer did not share a contact, reply in the inbox`,
      });
      return { text: CONTACT_CAPTURED_MESSAGE, resolved: true };
    }

    await setBrief(conversationId, { ...brief, [ASK_COUNT_KEY]: String(asks + 1) });
    return { text: CONTACT_RETRY_MESSAGE, resolved: false };
  }

  // --- First leg: does this message describe a ₹2 lakh+ build? ---
  //
  // Both conditions matter. A build request with no budget goes to the
  // questionnaire as before, and a bare figure with no build request ("the
  // 5090 is 250000?") is a price question, not a lead.
  if (!looksLikeBuild || !isHighValueBudget(text)) return null;

  return beginHighValueCapture({
    conversationId,
    channel,
    customer,
    budget: text.trim().slice(0, 200),
    originalMessage: text,
  });
}

/**
 * Starts the capture for a budget we already know is high-value, skipping
 * detection.
 *
 * The questionnaire needs this: a customer who taps "Above ₹2 lakh" on the
 * budget question has told us the same thing as someone who types "need a
 * build above 2 lakhs", but the tapped label is not a build-request phrase and
 * would never match. This is also the shape the 14 Dec unanswered website
 * message arrived in.
 */
export async function beginHighValueCapture(params: {
  conversationId: string;
  channel: string;
  customer: string;
  budget: string;
  originalMessage: string;
}): Promise<HighValueStep> {
  const { conversationId, channel, customer, budget, originalMessage } = params;
  const brief = (await getBrief(conversationId)) ?? {};
  const budgetPhrase = budget.trim().slice(0, 200);

  if (SELF_IDENTIFYING.has(channel)) {
    // Their handle is the conversation — don't ask for what we already have.
    await routeHighValueLead({
      channel,
      customer,
      budget: budgetPhrase,
      contact: channel === "email" ? { email: customer } : { phone: customer },
      originalMessage,
    });
    return { text: contactOnFileMessage(channel), resolved: true };
  }

  await setBrief(conversationId, {
    ...brief,
    [AWAITING_KEY]: "1",
    [BUDGET_KEY]: budgetPhrase,
    [ORIGINAL_KEY]: originalMessage,
    [ASK_COUNT_KEY]: "1",
  });
  return { text: CONTACT_REQUEST_MESSAGE, resolved: false };
}

/** Removes this module's keys, leaving any questionnaire answers intact. */
function clearHighValueKeys(brief: Record<string, string>): Record<string, string> {
  const next = { ...brief };
  delete next[AWAITING_KEY];
  delete next[BUDGET_KEY];
  delete next[ORIGINAL_KEY];
  delete next[ASK_COUNT_KEY];
  return next;
}

/**
 * True when we're mid-capture. Callers use this to skip the menu fallback and
 * the categoriser, so a plain "9876543210" isn't read as an unreadable message
 * or filed as "other".
 */
export async function isAwaitingHighValueContact(conversationId: string): Promise<boolean> {
  const brief = await getBrief(conversationId);
  return Boolean(brief?.[AWAITING_KEY]);
}
