import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { findRelevantProducts } from "./product-knowledge";
import { generateQuotationPDF, type QuotationItem } from "./quotation-pdf";
import { generateQuotationNo } from "@/lib/id-generator";
import { generateReply } from "./llm/router";
import { appendMessage } from "./conversation-store";
import { notifyAdminOfQuotationRequest } from "./admin-alerts";
import { routeUnmatchedParts } from "./quote-routing";
import { openSourcingRequest } from "./sourcing";
import { getBrief } from "./build-brief";
import type { NormalizedMessage } from "./types";

/**
 * Multi-product quotation flow: customer asks for pricing on several named
 * products at once ("quote me a 7800X3D, an RTX 5060, and 32GB of RAM") ->
 * every product gets looked up and checked against the live catalog -> if
 * everything's found and in stock, a branded PDF quotation (quotation-pdf.ts)
 * is generated and sent as a document; if anything's missing or out of
 * stock, the customer gets a "we're checking availability" holding reply and
 * the admin gets an email naming exactly what still needs manual checking
 * (admin-alerts.ts's notifyAdminOfQuotationRequest).
 *
 * Deliberately separate from the normal single-product reply path in
 * orchestrator.ts (findMentionedProduct etc.) — that path answers a
 * conversational question about one product; this one is triggered
 * explicitly for "give me a quote/price list" requests and always resolves
 * every named product against the database itself, never trusting an LLM's
 * idea of a price.
 */

export interface QuotationResult {
  text: string;
  media?: { url: string; type: "document"; caption?: string };
}

const QUOTATION_SIGNAL = /\b(quote|quotation|price\s*list|pricing)\b/i;

/**
 * Cheap pre-filter so a plain "what's the price of the 7800X3D" (a single
 * product — handled fine by the existing conversational flow) or an
 * unrelated message doesn't pay for an extra LLM call just to find out it
 * wasn't a quotation request. Not perfectly precise on its own — the actual
 * decision is "did extraction find 2+ distinct products," which runs next.
 */
function looksLikeQuotationRequest(text: string): boolean {
  if (QUOTATION_SIGNAL.test(text)) return true;
  const mentionsPriceOrCost = /\b(price|cost|prices|costs)\b/i.test(text);
  const mentionsMultipleItems = /,| and |\+/i.test(text);
  return Boolean(mentionsPriceOrCost && mentionsMultipleItems);
}

const EXTRACTION_PROMPT =
  "You extract a shopping list from a customer's message for a PC parts store. " +
  "Read the customer's message and output ONLY a JSON array of short product search terms — " +
  'one per distinct product they want priced/quoted, e.g. ["ryzen 7 7800x3d", "rtx 5060", "32gb ddr5 ram"]. ' +
  "No other text, no markdown, no code fences — just the raw JSON array. " +
  "If the message isn't asking for pricing on specific products, output [].";

async function extractQuotationTerms(userMessage: string): Promise<string[]> {
  try {
    const { text } = await generateReply(EXTRACTION_PROMPT, [], userMessage);
    const cleaned = text
      .trim()
      .replace(/^```(?:json)?/i, "")
      .replace(/```$/, "")
      .trim();
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((term): term is string => typeof term === "string" && term.trim().length > 0)
      .map((term) => term.trim());
  } catch (err) {
    console.error(`[chatbot:quotation] term extraction failed: ${(err as Error).message}`);
    return [];
  }
}

const inr = (n: number) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

// Identity-bearing tokens of a search term: anything containing a digit — model
// numbers ("4060", "7800x3d") and capacities ("32gb", "1tb"). These are what
// tell one product from another; generic words ("rtx", "ram", "ddr5-less") don't.
function identityTokens(term: string): string[] {
  return term
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9]/g, ""))
    .filter((t) => t.length >= 3 && /\d/.test(t));
}

/**
 * Strict identity check between an extracted term and a candidate product.
 *
 * WHY (docs/CHATBOT_ARCHITECTURE.md §6 — "the catalogue is the only thing that
 * exists"): findRelevantProducts is a *relevance* search, not an identity match.
 * For a specific-part term it can return the cheapest in-category product or a
 * loose fuzzy hit, and this flow used to take its top row verbatim. That is how a
 * customer's deliberately-fake "RTX 4060 10GB" fuzzy-matched a real RTX 4060
 * (8GB) and would have been quoted a card they never asked for — the exact
 * invented-product failure §6 was written to kill. Require every identity token
 * of the term to actually appear in the product's identity, else it's not a
 * match. A term with no model-number tokens ("wireless mouse") has nothing to
 * verify, so it defers to the matcher's own ranking by returning true.
 */
function confidentlyMatches(
  term: string,
  p: { breadcrumb_name?: string | null; nickname?: string | null; configurator_name?: string | null; name: string }
): boolean {
  const tokens = identityTokens(term);
  if (tokens.length === 0) return true;
  const identity = [p.breadcrumb_name, p.nickname, p.configurator_name, p.name]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return tokens.every((t) => identity.includes(t));
}

// The guaranteed deliverable. The PDF is a nicety on top of this; if PDF render
// or upload fails, the customer still gets real catalogue prices as text rather
// than an apology (Dec 2026 incident: a PDF failure sent the apology fallback
// and the customer got no quote at all).
function formatPlainQuote(items: QuotationItem[]): string {
  const lines = items.map((it) => `• ${it.name} — ${inr(it.price)}`);
  const total = items.reduce((s, it) => s + (Number(it.price) || 0), 0);
  return [
    "Here's your quotation with the latest pricing:",
    "",
    ...lines,
    "",
    `Estimated total: ${inr(total)}`,
    "",
    "Prices are subject to stock availability and may change slightly at checkout once taxes/shipping are added. Let me know if you'd like to proceed or adjust anything!",
  ].join("\n");
}

type MatchedLine = QuotationItem & { productId: string | null };

const prettyCat = (s: string) => String(s || "other").replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Persist a chatbot quote as a first-class `quotations` row — number, customer
 * link, record (§2.1, the backbone: before this, no WhatsApp/website quote had
 * any of those). The line tree is snapshotted in `data.cats` exactly like admin
 * quotations, each line carrying productId. Marked sent/final because the quote
 * is delivered in the same turn (`final` = sent, the existing meaning).
 *
 * BEST-EFFORT: a persistence failure must never stop the customer getting their
 * quote (§9). Does NOT fork the admin creation path — it reuses the same table,
 * the same number generator, and the same email-then-phone customer dedupe.
 */
async function persistChatbotQuotation(
  msg: NormalizedMessage,
  conversationId: string,
  lines: MatchedLine[]
): Promise<void> {
  try {
    const quotationNo = await generateQuotationNo(supabaseAdmin);
    // WhatsApp's externalUserId is the customer's phone; the website is an
    // anonymous visitorId (not a usable contact), so there's no link there.
    const phone = msg.channel === "whatsapp" ? msg.externalUserId : null;

    let customerId: string | null = null;
    if (phone) {
      const { data: existing } = await supabaseAdmin.from("customers").select("id").eq("phone", phone).limit(1);
      if (existing?.[0]) {
        customerId = existing[0].id;
      } else {
        const { data } = await supabaseAdmin.from("customers").insert({ phone, source: "chatbot" }).select("id").single();
        customerId = data?.id ?? null;
      }
    }

    const byCat = new Map<string, { dbCat: string; label: string; parts: unknown[] }>();
    for (const l of lines) {
      const cat = l.category || "other";
      if (!byCat.has(cat)) byCat.set(cat, { dbCat: cat, label: prettyCat(cat), parts: [] });
      byCat.get(cat)!.parts.push({ name: l.name, price: l.price, qty: 1, productId: l.productId, manual: false });
    }
    const cats = [...byCat.values()];
    const total = lines.reduce((s, l) => s + (Number(l.price) || 0), 0);

    await supabaseAdmin.from("quotations").insert({
      quotation_no: quotationNo,
      title: `Chatbot quotation (${msg.channel})`,
      customer_phone: phone,
      customer_id: customerId,
      quote_date: new Date().toISOString().slice(0, 10),
      status: "final", // final = sent (existing meaning)
      pipeline_status: "sent",
      source: "chatbot",
      conversation_id: conversationId,
      sent_at: new Date().toISOString(),
      sent_channel: msg.channel,
      gst_location: "punjab",
      gst_inclusive: true, // distributor-cost-derived prices are GST-inclusive (§6.1) — must never be false
      delivery: 0,
      delivery_amount: 0,
      delivery_confirmed: true,
      pricing_mode: "percent_only",
      data: { cats, showGst: false, deliveryMode: "included" },
      total,
    });
    console.log(`[chatbot:quotation] recorded ${quotationNo} (${lines.length} lines) for conversation ${conversationId}`);
  } catch (e) {
    console.error(`[chatbot:quotation] failed to record quotations row (non-fatal): ${(e as Error).message}`);
  }
}

/**
 * Returns null when this message isn't (or doesn't resolve to) a
 * multi-product quotation request — the caller should fall through to the
 * normal reply flow in that case, exactly as if this function didn't exist.
 */
export async function tryHandleQuotationRequest(
  msg: NormalizedMessage,
  conversationId: string
): Promise<QuotationResult | null> {
  if (!looksLikeQuotationRequest(msg.text)) return null;

  const terms = await extractQuotationTerms(msg.text);
  if (terms.length < 2) return null; // a single product is the normal flow's job, not this one's

  // productId rides alongside each matched line so the persisted quotation can
  // trace back to the catalogue item (§2.1); the snapshot price stays authoritative.
  const matched: (QuotationItem & { productId: string | null })[] = [];
  const missing: string[] = [];

  for (const term of terms) {
    // Pull several candidates (not just the top one) so the right product isn't
    // missed when a less-relevant row happens to rank first, then accept only a
    // candidate that is both in stock AND a strict identity match (see
    // confidentlyMatches — this is what stops an invented "RTX 4060 10GB" from
    // being quoted as a real 4060).
    const candidates = await findRelevantProducts(term, 8);
    const best = candidates.find((c) => c.in_stock && confidentlyMatches(term, c));
    if (best) {
      matched.push({
        name: best.breadcrumb_name?.trim() || best.name,
        price: best.price,
        category: best.category,
        productId: best.id ?? null,
      });
    } else {
      if (candidates[0]) {
        console.log(
          `[chatbot:quotation] "${term}" not quoted — top candidate "${candidates[0].breadcrumb_name || candidates[0].name}" is not a confident identity match or is out of stock; routing for manual check`
        );
      }
      missing.push(term);
    }
  }

  if (missing.length > 0) {
    console.log(
      `[chatbot:quotation] holding reply — requested: ${terms.join(", ")} — unresolved/out of stock: ${missing.join(", ")}`
    );
    // Straight to whoever sources parts, not just an email that may go unread
    // — this is a customer waiting on a price, and the list of exactly what
    // needs checking is the whole job.
    await routeUnmatchedParts({
      channel: msg.channel,
      customer: msg.externalUserId,
      requested: terms,
      missing,
    });
    // Opens the distributor round-trip so his reply has something to attach
    // to — without this his message arrives as an orphan with no customer,
    // no brief and nothing to check a substitution against.
    await openSourcingRequest({
      conversationId,
      customerChannel: msg.channel,
      customerExternalId: msg.externalUserId,
      requestedParts: missing,
      brief: await getBrief(conversationId),
    });
    await notifyAdminOfQuotationRequest({
      channel: msg.channel,
      externalUserId: msg.externalUserId,
      requestedTerms: terms,
      missingTerms: missing,
    });
    const holdingReply =
      "Let us check the availability of the products — we'll send you the quotation soon. Have any other queries?";
    await appendMessage(conversationId, "assistant", holdingReply, "quotation-pending");
    return { text: holdingReply };
  }

  // The prices are already in hand (matched[]). Whatever happens with the PDF,
  // the customer must leave with those prices — never an apology (Dec 2026).
  const plainQuote = formatPlainQuote(matched);

  // Record the quote as a real quotations row NOW, before the PDF steps, so it's
  // captured whether the customer ends up with the PDF or the text fallback —
  // the prices are the same either way. Best-effort; never blocks delivery (§2.1).
  await persistChatbotQuotation(msg, conversationId, matched);

  // Step 1 — render the PDF. A render failure (fonts, @react-pdf, bad data) is
  // logged distinctly from an upload failure so the Vercel log alone tells you
  // which half broke, without a code dig.
  let pdf: Buffer;
  try {
    pdf = await generateQuotationPDF(matched);
  } catch (err) {
    console.error(`[chatbot:quotation] PDF render failed — sending prices as text: ${(err as Error).message}`);
    await appendMessage(conversationId, "assistant", plainQuote, "quotation");
    return { text: plainQuote };
  }

  // Step 2 — upload to storage + get a public URL. Distinct catch: a storage
  // outage / bad bucket is a different problem from a render error.
  let pdfUrl: string;
  try {
    const objectPath = `quotations/${conversationId}/${Date.now()}-quotation.pdf`;
    const { error: uploadError } = await supabaseAdmin.storage
      .from("chatbot-media")
      .upload(objectPath, pdf, { contentType: "application/pdf", upsert: false });
    if (uploadError) throw new Error(uploadError.message);
    pdfUrl = supabaseAdmin.storage.from("chatbot-media").getPublicUrl(objectPath).data.publicUrl;
  } catch (err) {
    console.error(`[chatbot:quotation] storage upload failed — sending prices as text: ${(err as Error).message}`);
    await appendMessage(conversationId, "assistant", plainQuote, "quotation");
    return { text: plainQuote };
  }

  const replyText =
    "Here's your quotation with the latest pricing — let me know if you'd like to proceed or need anything adjusted!";
  await appendMessage(conversationId, "assistant", replyText, "quotation", { url: pdfUrl, type: "document" });

  return {
    text: replyText,
    media: { url: pdfUrl, type: "document", caption: "Rig Builders — Quotation" },
  };
}
