/**
 * High-value build enquiries — anything at or above ₹2,00,000.
 *
 * A ₹2 lakh+ build is not a question the assistant should try to answer. The
 * parts list at that budget is a conversation (workstation vs halo gaming,
 * which panel, how much storage, whether the customer wants last-gen flagship
 * or current-gen mid), the margin justifies a phone call, and the transcripts
 * show exactly what happens otherwise: on 14 Dec a visitor said "budget Above
 * ₹2 lakh" on the website and got nothing back at all.
 *
 * So: capture a way to reach them, say someone will call, alert the team.
 * Nothing else — no speculative parts list, no price.
 *
 * Deliberately separate from build-brief-flow.ts. The questionnaire's job is
 * to gather enough to quote automatically; this is the case where we have
 * decided not to quote automatically at all.
 */

/** At or above this, a person handles it. In rupees. */
export const HIGH_VALUE_THRESHOLD = 200_000;

/**
 * Reads a rupee figure out of free text.
 *
 * Returns the TOP of a range, and treats "above"/"over"/"more than" as being
 * at least the figure named — "above 2 lakh" is a ₹2 lakh+ enquiry, and
 * rounding it down to just under the threshold would be the one reading that
 * defeats the purpose.
 *
 * Unlike extractBudgetPhrase (build-brief.ts), which keeps the customer's
 * wording for the human reading the brief, this throws the wording away and
 * returns a number, because the only question here is which side of the
 * threshold it falls on.
 */
export function parseBudgetAmount(text: string): number | null {
  const lower = text.toLowerCase().replace(/,/g, "");
  let highest: number | null = null;

  // "2 lakh", "2.5 lakhs", "2 lac", "2l", "150k", "80 k"
  const scaled = /(\d+(?:\.\d+)?)\s*(lakhs?|lacs?|l|k)\b/g;
  for (const match of lower.matchAll(scaled)) {
    const value = Number(match[1]);
    if (!Number.isFinite(value)) continue;
    const unit = match[2];
    // A bare "l" is only a lakh next to a plausible budget number — "2l" yes,
    // "ddr4 16gb 3200 l" is not a budget at all. Capping at 99 keeps it from
    // reading a model number as lakhs.
    const multiplier = unit.startsWith("k") ? 1_000 : 100_000;
    if (multiplier === 100_000 && value > 99) continue;
    const amount = value * multiplier;
    if (highest === null || amount > highest) highest = amount;
  }

  // Plain figures: "₹200000", "250000 budget", "rs 180000". Four digits
  // minimum so a product's 3200 MHz or a 4070 doesn't register.
  const plain = /(?:₹|rs\.?\s*|inr\s*)?(\d{4,8})\b/g;
  for (const match of lower.matchAll(plain)) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) continue;
    // Skip anything that looks like a part number rather than money: a bare
    // 4-digit figure under ₹10,000 is far more likely "3200" or "5070" than a
    // budget, and a genuine sub-10k budget isn't high-value anyway.
    if (amount < 10_000) continue;
    if (highest === null || amount > highest) highest = amount;
  }

  return highest;
}

/**
 * High-value test for a BAND TAP, using the band's lower bound.
 *
 * WHY this exists separately from isHighValueBudget: a menu/questionnaire band
 * is a bucket, and parsing its label takes the TOP of the range. On 28 Dec a
 * customer who tapped "₹1 lakh to ₹2 lakh" was read as 2,00,000, tripped the
 * threshold, and got the call-back path instead of the questionnaire — their
 * real budget was ₹1.3 lakh. A tap must be judged by its FLOOR: someone who
 * might spend ₹1 lakh is not a ₹2 lakh lead. Free text keeps isHighValueBudget,
 * where taking the top ("up to 2 lakh") is the correct reading.
 *
 * Note the new ₹1.75–2 lakh band's label still parses to 2,00,000 — which is
 * exactly why a tap must use minBudget (175000 → questionnaire), not the label.
 */
export function isHighValueBand(minBudget: number | null | undefined): boolean {
  return (minBudget ?? 0) >= HIGH_VALUE_THRESHOLD;
}

/**
 * True when the message describes a budget at or above the threshold.
 *
 * Takes the message text rather than a parsed figure so callers don't each
 * reimplement the "above 2 lakh" edge case.
 */
export function isHighValueBudget(text: string): boolean {
  const amount = parseBudgetAmount(text);
  if (amount === null) return false;
  if (amount >= HIGH_VALUE_THRESHOLD) return true;

  // "above/over/upwards of 2 lakh" where the figure itself is the threshold
  // minus nothing — already caught above. This covers "above 1.9 lakh", which
  // is an open-ended enquiry that starts just under the line.
  if (/\b(above|over|more than|upwards of|starting (at|from)|\+)\b/i.test(text)) {
    return amount >= HIGH_VALUE_THRESHOLD * 0.9;
  }
  return false;
}

/**
 * True when the message is the customer stating a budget, rather than asking
 * what something costs.
 *
 * The distinction matters: "budget Above ₹2 lakh" (14 Dec, website, never
 * answered) is a lead, while "is the 5090 around 250000?" is a price question
 * that should get a catalogue answer. Requiring an explicit budget word keeps
 * the two apart — a bare figure next to a product name never matches.
 */
export function looksLikeBudgetStatement(text: string): boolean {
  return /\bbudget\b|\bprice range\b|\bbudget is\b|\blooking to spend\b|\bcan spend\b/i.test(text);
}

/** Asked on channels where we have no way to reach them (the website widget). */
export const CONTACT_REQUEST_MESSAGE =
  "That's a serious build, and at that budget I'd rather one of our builders walked you through the " +
  "options than have me guess at a parts list.\n\n" +
  "Could you share your mobile number or email ID? Our team will get in touch as soon as possible.";

/** Said once we have a way to reach them. */
export const CONTACT_CAPTURED_MESSAGE =
  "Thank you — I've passed this to our team. They'll contact you as soon as possible to put the build " +
  "together with you.";

const HIGH_VALUE_OPENER =
  "That's a serious build, and at that budget I'd rather one of our builders walked you through the " +
  "options than have me guess at a parts list.\n\n";

/**
 * Said on channels where the conversation itself is the contact detail.
 *
 * Worded per channel because the generic version was visibly silly: on email
 * it would have asked someone for an email address we were in the middle of
 * replying to. Asking a customer for something they have already given is the
 * fastest way to look like nobody is reading.
 */
export function contactOnFileMessage(channel: string): string {
  const where =
    channel === "email"
      ? "I've passed this to our team along with your email address"
      : "I've passed this to our team along with this number";
  return `${HIGH_VALUE_OPENER}${where} — they'll contact you as soon as possible.`;
}

export interface ExtractedContact {
  phone?: string;
  email?: string;
}

/**
 * Pulls a phone number or email out of a reply to CONTACT_REQUEST_MESSAGE.
 *
 * Indian mobile numbers only for the phone side: 10 digits starting 6-9,
 * optionally with +91/0 in front and spaces or dashes through the middle.
 * Returns null when neither is present, which the caller treats as "ask once
 * more" rather than as a refusal.
 */
export function extractContact(text: string): ExtractedContact | null {
  const found: ExtractedContact = {};

  const email = text.match(/[\w.+-]+@[\w-]+\.[\w.-]{2,}/);
  if (email) found.email = email[0];

  const digits = text.replace(/[^\d+]/g, "");
  const phone = digits.match(/(?:\+?91|0)?([6-9]\d{9})(?!\d)/);
  if (phone) found.phone = phone[1];

  return found.phone || found.email ? found : null;
}

/** Second ask, when the first reply had no usable contact in it. */
export const CONTACT_RETRY_MESSAGE =
  "Sorry, I didn't catch a number or email in that. Could you type just your 10-digit mobile number, or " +
  "your email ID? If you'd rather not, you can reach us directly on WhatsApp at 7707801014.";
