/**
 * Decision-path test for the chatbot.
 *
 * Runs messages through the same predicates the orchestrator uses, in the same
 * order, and prints what the bot would do with each. It does NOT call the
 * model or touch Supabase — this tests ROUTING, which is where every bug in
 * the 15 Dec export lived. A wrong route is a wrong answer no matter how good
 * the model is.
 *
 *   npx tsx scripts/chatbot-decision-test.ts
 *
 * Add a row to CASES whenever a real conversation goes wrong, with `expect`
 * set to what should have happened. A failing row is a bug; a passing row is
 * a regression that can't come back silently.
 */

import { looksAutomated, preLlmMenuTrigger } from "../lib/chatbot/menu-trigger";
import { isHandoffRequest } from "../lib/chatbot/handoff";
import {
  isHighValueBudget,
  isHighValueBand,
  looksLikeBudgetStatement,
  parseBudgetAmount,
  HIGH_VALUE_THRESHOLD,
} from "../lib/chatbot/high-value";
import { looksLikeBuildRequest, parseBriefReplyId } from "../lib/chatbot/build-brief-flow";

/** Every outcome a message can reach before the model is involved. */
type Route =
  | "silent-automated"
  | "brief-answer"
  | "high-value"
  | "menu"
  | "handoff"
  | "questionnaire"
  | "assistant";

interface Case {
  /** What the customer sent. */
  text: string;
  /** A tapped button id, when the message is a tap rather than typing. */
  replyId?: string;
  /** "whatsapp" has the customer's number already; "website" does not. */
  channel?: "whatsapp" | "website";
  expect: Route;
  /** Why this case exists — a real conversation, or a boundary worth pinning. */
  note: string;
}

/**
 * Mirrors handleMessage()'s order. Kept deliberately dumb and linear: if this
 * drifts from the orchestrator the test is worthless, so it should read like
 * the numbered list in docs/CHATBOT_ARCHITECTURE.md §2 and nothing more.
 *
 * Stops at the first route that claims the message, exactly as the real
 * sequence does. The categoriser sits between handoff and the questionnaire
 * and needs the model, so anything reaching it is reported as "assistant" —
 * which is also what happens when it declines to handle the message.
 */
function route(c: Case): Route {
  const channel = c.channel ?? "whatsapp";

  if (looksAutomated(c.text)) return "silent-automated";

  if (c.replyId) {
    if (parseBriefReplyId(c.replyId)) return "brief-answer";
  }

  const looksLikeBuild = looksLikeBuildRequest(c.text) || looksLikeBudgetStatement(c.text);
  if (looksLikeBuild && isHighValueBudget(c.text)) return "high-value";

  if (!c.replyId && preLlmMenuTrigger(c.text)) return "menu";

  if (isHandoffRequest(c.text)) return "handoff";

  if (looksLikeBuildRequest(c.text)) return "questionnaire";

  void channel;
  return "assistant";
}

const CASES: Case[] = [
  // --- Greetings: must open the menu, never reach the model ---
  { text: "hi", expect: "menu", note: "the baseline" },
  { text: "Hello!", expect: "menu", note: "capitals and punctuation" },
  { text: "Hi lo", expect: "menu", note: "8 Dec — was answered generically" },
  { text: "hlo ji", expect: "menu", note: "Hinglish + honorific" },
  { text: "hello ji", expect: "menu", note: "honorific stripped, not listed" },
  { text: "namaste bhai", expect: "menu", note: "honorific on a Hindi greeting" },
  { text: "good morning sir", expect: "menu", note: "honorific on a time greeting" },
  { text: "👍", expect: "menu", note: "emoji only" },
  { text: "   ", expect: "menu", note: "whitespace only" },
  { text: "[Customer sent a sticker]", expect: "menu", note: "unreadable placeholder" },

  // --- Greetings that are NOT greetings: a question wearing one ---
  {
    text: "hi, do you have 32gb ddr5 in stock",
    expect: "assistant",
    note: "greeting prefix must not swallow a real question",
  },
  { text: "hello, what is the price of rtx 5070", expect: "assistant", note: "same, with a price ask" },

  // --- Machine senders: silence, no paid call ---
  {
    text: "We are unable to understand your response. For details about your Amazon orders, visit the Help section.",
    expect: "silent-automated",
    note: "15 Oct — 32 paid replies to this",
  },
  {
    text: "Your ticket has been logged. Reply with STOP if you don't want to receive these messages.",
    expect: "silent-automated",
    note: "opt-out footer",
  },
  {
    text: "This is an automated message. Do not reply to this message.",
    expect: "silent-automated",
    note: "states it outright",
  },
  {
    text: "Can I stop by the shop on Sunday?",
    expect: "assistant",
    note: "a real question must not be mistaken for a machine",
  },

  // --- High value: ₹2 lakh and up ---
  {
    text: "i need a build above 2 lakhs",
    expect: "high-value",
    note: "the message that prompted this feature",
  },
  {
    text: "budget Above ₹2 lakh",
    channel: "website",
    expect: "high-value",
    note: "14 Dec — got no reply at all",
  },
  { text: "my budget is 2.5 lakh, want a workstation", expect: "high-value", note: "stated budget" },
  { text: "build me a gaming pc for 250000", expect: "high-value", note: "plain figure" },
  { text: "need a custom rig, 3 lakh", expect: "high-value", note: "well over" },
  { text: "want to build a pc, budget 2L", expect: "high-value", note: "the 2L shorthand" },

  // --- Just under, or not a budget at all: must NOT divert ---
  {
    text: "build me a gaming pc under 1 lakh",
    expect: "questionnaire",
    note: "ordinary build — the questionnaire still owns this",
  },
  { text: "need a pc for around 80k", expect: "questionnaire", note: "well under" },
  {
    text: "gaming pc, budget 150000",
    expect: "questionnaire",
    note: "under the line — one rupee of policy, not a vibe",
  },
  {
    text: "is the 5090 around 250000?",
    expect: "assistant",
    note: "a price question, not a lead — must reach the catalogue",
  },
  // Website guided-menu band taps: the widget sends the band's FLOOR as the
  // single figure (not the range label), so the free-text parser lands on the
  // floor. This is the 28 Dec fix for the website channel — a ₹1.75-2L tap must
  // not become a ₹2 lakh lead.
  {
    text: "I'd like a custom PC for gaming, budget around ₹1,75,000.",
    channel: "website",
    expect: "questionnaire",
    note: "28 Dec — a 1.75-2L band tap routes by its floor, not the 2L ceiling",
  },
  {
    text: "I'd like a custom PC for gaming, budget ₹2,00,000+.",
    channel: "website",
    expect: "high-value",
    note: "the open top band (floor = 2L) still correctly diverts",
  },
  {
    text: "do you stock ddr4 16gb 3200mhz",
    expect: "assistant",
    note: "part numbers must never parse as money",
  },

  // --- Handoff: an explicit request for a person wins ---
  {
    text: "I'd like to talk to a member of the team",
    expect: "handoff",
    note: "13 Dec — was filed as category:other",
  },
  { text: "can i speak to someone", expect: "handoff", note: "plain phrasing" },
  { text: "please call me back", expect: "handoff", note: "callback" },
  { text: "is someone from your team available", expect: "handoff", note: "the team, not 'a human'" },
  {
    text: "can your team build me a gaming pc under 1 lakh",
    expect: "questionnaire",
    note: "mentions the team but is a lead — handoff must not hijack it",
  },
  {
    text: "looking for a pc case",
    expect: "assistant",
    note: "a part, not a build — must reach the catalogue",
  },
  { text: "want a new rig", expect: "questionnaire", note: "build noun, no budget yet" },

  // --- Taps ---
  {
    text: "[Customer selected: No preference]",
    replyId: "brief::gpu::any",
    expect: "brief-answer",
    note: "8 Dec — re-rendered the root menu after every answer",
  },
  {
    text: "[Customer selected: AMD]",
    replyId: "menu::cpu-brand::amd",
    expect: "assistant",
    note: "a real menu tap is not a brief answer",
  },

  // --- Ordinary traffic ---
  { text: "what are your shop timings", expect: "assistant", note: "plain question" },
  { text: "do you deliver to chandigarh", expect: "assistant", note: "plain question" },
];

let failures = 0;
const width = Math.min(52, Math.max(...CASES.map((c) => c.text.trim().length)) + 2);

console.log(`\nChatbot decision paths — ${CASES.length} cases\n${"─".repeat(78)}`);

for (const c of CASES) {
  const got = route(c);
  const ok = got === c.expect;
  if (!ok) failures++;

  const label = (c.text.trim() || "(empty)").replace(/\s+/g, " ").slice(0, width).padEnd(width);
  const mark = ok ? "ok  " : "FAIL";
  console.log(`${mark} ${label} → ${got}${ok ? "" : `  (expected ${c.expect})`}`);
  if (!ok) console.log(`     ↳ ${c.note}`);
}

console.log("─".repeat(78));

// Budget parsing shown separately: when a high-value case fails, the first
// question is always whether the figure was read correctly or the intent was.
console.log("\nBudget parsing\n" + "─".repeat(78));
for (const c of CASES.filter((x) => parseBudgetAmount(x.text) !== null)) {
  const amount = parseBudgetAmount(c.text);
  console.log(
    `${(amount ?? 0).toLocaleString("en-IN").padStart(10)}  ` +
      `${isHighValueBudget(c.text) ? "HIGH" : "    "}  ${c.text.trim().slice(0, 50)}`
  );
}

// Budget BAND TAPS are judged by the band's floor (minBudget), never by parsing
// the label — a questionnaire/menu tap goes through isHighValueBand, not the
// text parser. This is the 28 Dec fix: "₹1 lakh to ₹2 lakh" tapped is a ₹1 lakh
// floor (questionnaire), even though the label parses to 2,00,000 (high-value).
console.log("\nBudget band taps — routed by floor, not label\n" + "─".repeat(78));
const BAND_CASES: { label: string; minBudget: number | null; expectHighValue: boolean; note: string }[] = [
  { label: "₹50,000 – ₹1 lakh", minBudget: 50_000, expectHighValue: false, note: "floor well under" },
  { label: "₹1 lakh – ₹1.25 lakh", minBudget: 100_000, expectHighValue: false, note: "28 Dec: ₹1 lakh floor is not a ₹2 lakh lead" },
  { label: "₹1.75 lakh – ₹2 lakh", minBudget: 175_000, expectHighValue: false, note: "label parses to 2L, but the FLOOR is 1.75L → questionnaire" },
  { label: "₹2 lakh +", minBudget: 200_000, expectHighValue: true, note: "open top band — floor at the threshold still diverts" },
];
for (const b of BAND_CASES) {
  const got = isHighValueBand(b.minBudget);
  const ok = got === b.expectHighValue;
  if (!ok) failures++;
  const labelParse = parseBudgetAmount(b.label);
  const trap = labelParse !== null && labelParse >= HIGH_VALUE_THRESHOLD && !b.expectHighValue ? "  ⚠ label would misparse HIGH" : "";
  console.log(
    `${ok ? "ok  " : "FAIL"} ${b.label.padEnd(24)} floor ${(b.minBudget ?? 0).toLocaleString("en-IN").padStart(9)} → ${got ? "high-value" : "questionnaire"}${trap}`
  );
  if (!ok) console.log(`     ↳ ${b.note}`);
}
console.log("─".repeat(78));

console.log(
  `\n${failures === 0 ? "All cases routed as expected." : `${failures} FAILED.`}\n`
);
process.exit(failures === 0 ? 0 : 1);
