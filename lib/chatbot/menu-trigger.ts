/**
 * Decides when the guided menu should take over from the assistant.
 *
 * The menu is a FALLBACK, not the front door: someone who opens with "do you
 * have a 7800X3D" should get an answer, not a tree to tap through. It appears
 * only when there's nothing to answer, or when answering failed.
 *
 * Three tiers, ordered by cost — the first two run before any LLM call and are
 * free, the third costs the call we were going to make anyway:
 *
 *   1. No intent      "hi", "hello", a lone emoji. Nothing was asked, so
 *                     there's nothing to answer and no reason to pay a model
 *                     to discover that.
 *   2. Unreadable     Messages we already know we couldn't read, because WE
 *                     generated the placeholder text for them (stickers,
 *                     reactions, locations, WhatsApp's "unsupported" type).
 *                     These used to be sent to the model, which cost money
 *                     and produced a confused reply about inventory.
 *   3. Model gave up  The model is instructed to emit a sentinel when a
 *                     message is too vague or outside its scope (see
 *                     system-prompt.ts). Checking for an exact token beats
 *                     pattern-matching its hedging phrases, which would mean
 *                     chasing wording forever.
 *
 * Shared by both channels on purpose — WhatsApp and the website must never
 * disagree about what counts as "didn't understand".
 */

/** The model emits exactly this when it can't help. See SYSTEM_PROMPT. */
export const NEEDS_MENU_TOKEN = "NEEDS_MENU";

/**
 * The model emits this when the customer needs an actual person. Distinct
 * from NEEDS_MENU: a menu is for "I don't know what you want", this is for
 * "I know exactly what you want and I'm not the one who can do it".
 *
 * Added after reading real transcripts where the bot said "I'll forward your
 * details to a specialist right away" and "I've passed your number along to
 * our team" — neither of which happened, because it had no way to make them
 * happen. This token is that way.
 */
export const NEEDS_HUMAN_TOKEN = "NEEDS_HUMAN";

// Greetings and openers that carry no question. Matched on the whole message
// (after stripping punctuation), never as a substring — "hi, do you have
// 32gb ram" is a real question that happens to start with a greeting.
const NO_INTENT = new Set([
  "hi", "hii", "hiii", "hey", "heyy", "hello", "helo", "hlo", "yo",
  "namaste", "namaskar", "hola", "hai",
  "good morning", "good afternoon", "good evening", "gm", "ge",
  "hi there", "hello there", "hey there",
  "menu", "start", "help", "options", "test", "ok", "okay", "k",
  "?", "??", "???", "...",

  // Hinglish and mistyped openers. A customer who opened with "Hi lo" on
  // 8 Dec was classified as "other" and answered with a generic line instead
  // of being greeted and shown the menu. These are the forms that actually
  // turned up in the transcripts, plus the near neighbours of each.
  "hi lo", "hilo", "hey lo", "halo", "hallo", "hlw", "hlo ji",
  "haan", "haanji", "haan ji", "han ji", "ji", "ha",
  "kya hal hai", "kaise ho", "kaisa hai", "sat sri akal", "ram ram",
  "aap kaise ho", "hello bhai", "hi bhai",
  "yes", "yeah", "yep", "hmm", "hm", "oh", "achha", "acha", "thik hai",
]);

/**
 * Trailing politeness that carries no meaning of its own. Stripped before the
 * NO_INTENT lookup so "hello ji", "hi sir" and "namaste bhai" land on the
 * same entry as the bare greeting instead of needing one entry each.
 *
 * Only ever removed from the END of a message, and only for this lookup —
 * "sir can you quote me a 5070" keeps every word on its way to the model.
 */
const TRAILING_HONORIFICS = /\s+(ji|sir|madam|mam|maam|bhai|bro|boss|dear)$/i;

/**
 * Placeholder text the adapters produce for content we couldn't read. These
 * are our own strings, so matching them is exact rather than heuristic — see
 * adapters/whatsapp.ts, messenger.ts, instagram.ts.
 *
 * Deliberately NOT included: "[Customer sent an image]" and "[Customer sent a
 * file: ...]" when the download succeeded. Those are real messages with real
 * content attached, and belong with a human, not a menu.
 */
const UNREADABLE_MARKERS = [
  "sent a sticker",
  "reacted",
  "removed a reaction",
  "shared a location",
  "shared a contact",
  "message type whatsapp doesn't deliver",
  "unsupported whatsapp message type",
  "made an interactive selection",
];

export type MenuTriggerReason = "no-intent" | "unreadable" | "model-gave-up";

/**
 * Phrases that only ever appear in another company's automated reply.
 *
 * An Amazon auto-responder and this assistant exchanged 32 messages in one
 * sitting — each a paid model call, each politely explaining that Rig
 * Builders doesn't handle Amazon orders, to a machine that cannot read. A
 * redbus auto-reply did the same. Two bots will do this until someone
 * notices, so one of them has to stop.
 *
 * Matched loosely on purpose: a false positive means a human gets silence on
 * one message and writes again, which is cheap. A false negative is an
 * unbounded loop.
 */
const AUTOMATED_SENDER = [
  /reply with stop if you don'?t want to receive/i,
  /\bunsubscribe\b/i,
  /this is an automated (message|response|reply)/i,
  /do not reply to this (message|email)/i,
  /we are unable to understand your response/i,
  /raise your concern via the help section/i,
  /for details about your .{0,40} orders, visit/i,
  /\byou have received this message because\b/i,
  /^\s*your otp\b/i,
];

/**
 * True when the sender is another system, not a person.
 *
 * Deliberately separate from the menu tiers: the right response here is
 * nothing at all. Showing a menu to a machine is as pointless as answering
 * it, and still costs a send.
 */
export function looksAutomated(text: string): boolean {
  return AUTOMATED_SENDER.some((pattern) => pattern.test(text));
}

/** Normalises for comparison: lowercase, trimmed, trailing punctuation removed. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[!.,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Strips emoji so a message that is ONLY emoji normalises to empty. */
function withoutEmoji(text: string): string {
  return text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, "").trim();
}

/**
 * Tier 1 + 2, both free. Returns null when the message should go to the
 * assistant as normal.
 */
export function preLlmMenuTrigger(text: string): MenuTriggerReason | null {
  const raw = text ?? "";
  const normalised = normalise(raw);

  if (!normalised || !withoutEmoji(normalised)) return "no-intent";

  // Check the message both as it arrived and with a trailing honorific
  // removed, so "hello ji" needs no entry of its own.
  const bare = normalised.replace(TRAILING_HONORIFICS, "").trim();
  if (NO_INTENT.has(normalised) || (bare && NO_INTENT.has(bare))) return "no-intent";

  // A bracketed placeholder is always one of ours — real customer text very
  // rarely arrives wrapped in square brackets.
  if (normalised.startsWith("[") && normalised.endsWith("]")) {
    if (UNREADABLE_MARKERS.some((marker) => normalised.includes(marker))) return "unreadable";
  }

  return null;
}

/** Tier 3. True when the model signalled it couldn't help. */
export function modelGaveUp(reply: string): boolean {
  return reply.trim().toUpperCase().startsWith(NEEDS_MENU_TOKEN);
}

/** True when the model signalled the customer needs a person, not a menu. */
export function modelWantsHuman(reply: string): boolean {
  return reply.trim().toUpperCase().startsWith(NEEDS_HUMAN_TOKEN);
}

/** The line shown above the menu, worded for why it appeared. */
export function menuIntro(reason: MenuTriggerReason, isFirstContact: boolean): string {
  if (reason === "unreadable") {
    return "Sorry, I couldn't read that one. Could you pick an option below, or send it as a photo or plain text?";
  }
  if (reason === "model-gave-up") {
    return "I'm not sure I followed that. Maybe one of these is what you need?";
  }
  return isFirstContact
    ? "Hi! Welcome to Rig Builders. What can I help you with today?"
    : "Sure — what would you like to do?";
}
