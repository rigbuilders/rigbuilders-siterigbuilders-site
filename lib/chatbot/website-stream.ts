import {
  appendMessage,
  claimHandoff,
  findOrCreateActiveConversation,
  findOrCreateUser,
  getRecentHistory,
  updateConversationStatus,
} from "./conversation-store";
import { getGeminiConfig, getLlmApiConfig } from "./config";
import { isExcluded } from "./exclusions";
import { isHandoffRequest, HANDOFF_ACK_MESSAGE, CONFIRM_ACK_MESSAGE } from "./handoff";
import { notifyAdminOfHandoff, notifyWatchedNumberMessage } from "./admin-alerts";
import { notifyAdminOfNewMessage } from "./push-notify";
import { getWatched } from "./watchlist";
import { createGeminiProvider } from "./llm/providers/gemini";
import { streamOpenAICompatReply } from "./llm/providers/openai-compatible";
import { tryHighValueCapture } from "./high-value-flow";
import { looksLikeBuildRequest } from "./build-brief-flow";
import { looksLikeBudgetStatement } from "./high-value";
import { buildProductContext, findRelevantProducts, toProductCards, type ProductCard } from "./product-knowledge";
import { detectBuildIntent, buildQuoteContext, type BuildQuote } from "./build-recommender";
import { tryHandleQuotationRequest } from "./quotation-flow";
import { SYSTEM_PROMPT } from "./system-prompt";
import { menuIntro, modelGaveUp, modelWantsHuman, preLlmMenuTrigger } from "./menu-trigger";
import { notifyTelegramEscalation } from "./telegram";
import { applyCategory } from "./category-actions";
import { stripFormatting, createSanitizingTransform } from "./text-sanitizer";
import type { NormalizedMessage } from "./types";

const HANDED_OFF_NOTICE =
  "Thanks for the message — a member of the Rig Builders team will reply to you right here shortly.";

/**
 * Every response starts with one JSON line — {"type":"products","items":[...],
 * "build":null|BuildQuote} — followed by the plain-text reply. The widget
 * always reads that first line to get product cards (and, when present, a
 * full build quotation) for this turn, then streams the rest as text.
 * Keeping this as a fixed protocol (even when items is empty and build is
 * null) means the client never has to guess which shape a given response is.
 */
function withProductsHeader(
  cards: ProductCard[],
  build: BuildQuote | null,
  inner: ReadableStream<Uint8Array>,
  opts: { openMenu?: boolean } = {}
): ReadableStream<Uint8Array> {
  const headerBytes = new TextEncoder().encode(
    JSON.stringify({ type: "products", items: cards, build, openMenu: opts.openMenu ?? false }) + "\n"
  );
  const innerReader = inner.getReader();
  let headerSent = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(headerBytes);
        return;
      }
      const { done, value } = await innerReader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    async cancel() {
      await innerReader.cancel().catch(() => {});
    },
  });
}

/**
 * Wraps a single static string as a one-chunk ReadableStream, so the API
 * route can always return a stream regardless of which path this function
 * takes (real Together stream, a one-shot Gemini reply, hand-off notice, or
 * an error fallback) — the widget's fetch-and-read client code stays
 * identical either way.
 */
/**
 * Reads just enough of a stream to inspect its opening, then hands back a
 * stream that still replays everything from the start.
 *
 * Needed because the model's control signals (NEEDS_HUMAN, NEEDS_MENU) arrive
 * as the first thing in the reply, and on a streaming channel the first
 * tokens are on the customer's screen before anything downstream could react.
 * Without this the website literally streamed the word "NEEDS_HUMAN" to
 * customers — the sentinel checks existed only on the non-streaming Gemini
 * fallback, so the primary path had no idea what it was forwarding.
 *
 * Buffering ~48 characters costs a fraction of a second on normal replies and
 * nothing at all on the ones we end up discarding.
 */
async function peekStream(
  stream: ReadableStream<Uint8Array>,
  minChars = 48
): Promise<{ prefix: string; stream: ReadableStream<Uint8Array> }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const buffered: Uint8Array[] = [];
  let prefix = "";
  let upstreamDone = false;

  while (prefix.length < minChars) {
    const { done, value } = await reader.read();
    if (done) {
      upstreamDone = true;
      break;
    }
    if (value) {
      buffered.push(value);
      prefix += decoder.decode(value, { stream: true });
    }
  }

  const replayed = new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Replay what we consumed, then continue from where the reader is.
      if (buffered.length > 0) {
        controller.enqueue(buffered.shift() as Uint8Array);
        return;
      }
      if (upstreamDone) {
        controller.close();
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    async cancel() {
      await reader.cancel().catch(() => {});
    },
  });

  return { prefix, stream: replayed };
}

function staticStream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

/**
 * Website-channel counterpart to orchestrator.ts's handleMessage. Kept as a
 * separate function rather than reusing the orchestrator because the two
 * have genuinely different shapes: the orchestrator returns a finished
 * string (or null to stay silent) for channels where a webhook pushes the
 * reply out; the website widget needs a live token-by-token stream instead,
 * since "stay silent" isn't an option when a visitor is looking at a chat
 * window waiting for a response.
 *
 * Same underlying rules as every other channel though: message is always
 * persisted first, a handed_off conversation or an excluded visitor doesn't
 * get an LLM reply, a watched visitor triggers an admin alert regardless of
 * anything else, a customer-triggered handoff request pauses the bot the
 * same way it does on WhatsApp/Messenger/Instagram, and a multi-product
 * quotation request gets the same PDF flow. Everything shows up in the same
 * /admin/chatbot inbox either way.
 *
 * Never throws — always resolves to a stream, so the API route can just pipe
 * it straight through.
 */
export async function handleWebsiteMessage(
  visitorId: string,
  text: string
): Promise<ReadableStream<Uint8Array>> {
  try {
    const user = await findOrCreateUser("website", visitorId);
    const conversation = await findOrCreateActiveConversation(user.id, "website");

    await appendMessage(conversation.id, "user", text);

    // Same placement/reasoning as orchestrator.ts's equivalent call — fires
    // no matter what happens next in this function.
    await notifyAdminOfNewMessage({
      channel: "website",
      externalUserId: visitorId,
      text,
      conversationId: conversation.id,
    });

    // Fires regardless of bot/exclusion/handoff status below — same as
    // orchestrator.ts's equivalent check for the other channels.
    const watched = await getWatched("website", visitorId);
    if (watched) {
      await notifyWatchedNumberMessage({
        channel: "website",
        externalUserId: visitorId,
        label: watched.label,
        message: text,
      });
    }

    if (conversation.status === "handed_off") {
      return withProductsHeader([], null, staticStream(HANDED_OFF_NOTICE));
    }
    if (await isExcluded("website", visitorId)) {
      return withProductsHeader([], null, staticStream(HANDED_OFF_NOTICE));
    }

    // Customer explicitly asked for a human — same trigger and wording as
    // the WhatsApp/Messenger/Instagram path (handoff.ts), before spending an
    // LLM call on it.
    if (isHandoffRequest(text)) {
      await updateConversationStatus(conversation.id, "handed_off");
      await appendMessage(conversation.id, "assistant", HANDOFF_ACK_MESSAGE, "handoff");
      await notifyAdminOfHandoff({ channel: "website", externalUserId: visitorId, message: text });
      return withProductsHeader([], null, staticStream(HANDOFF_ACK_MESSAGE));
    }

    // A ₹2 lakh+ build, or the contact details we asked for in reply to one.
    // Same placement as the WhatsApp path (orchestrator.ts): ahead of the menu
    // fallback, so a typed-out mobile number isn't mistaken for a message with
    // no intent, and ahead of the categoriser. The 14 Dec "budget Above ₹2
    // lakh" visitor who got no reply at all is the reason this exists.
    try {
      const highValue = await tryHighValueCapture({
        conversationId: conversation.id,
        channel: "website",
        customer: visitorId,
        text,
        looksLikeBuild: looksLikeBuildRequest(text) || looksLikeBudgetStatement(text),
      });
      if (highValue) {
        await appendMessage(conversation.id, "assistant", highValue.text, "high-value");
        return withProductsHeader([], null, staticStream(highValue.text));
      }
    } catch (err) {
      console.error(`[chatbot:website] high-value capture failed: ${(err as Error).message}`);
    }

    // Tiers 1 and 2 of the menu fallback, shared with the other channels (see
    // menu-trigger.ts). The widget renders the menu itself in React, so the
    // server's job here is only to say "open it" — hence the sentinel in the
    // products header rather than a rendered menu payload.
    //
    // Note the asymmetry with WhatsApp, which is deliberate: there, the menu
    // waits to see what the customer sent first. Here the visitor clicked a
    // bubble and faces an empty box, so the widget opens the menu on launch —
    // there's no first message to read. Same rules, different opening move,
    // because the medium differs.
    const preTrigger = preLlmMenuTrigger(text);
    if (preTrigger) {
      const intro = menuIntro(preTrigger, false);
      await appendMessage(conversation.id, "assistant", intro, "menu");
      return withProductsHeader([], null, staticStream(intro), { openMenu: true });
    }

    // Same categoriser as every other channel (see category-actions.ts), so
    // a donation request or a cold pitch arriving through the widget is
    // handled identically to one arriving by email.
    try {
      const outcome = await applyCategory({
        text,
        channel: "website",
        externalUserId: visitorId,
        conversationId: conversation.id,
      });
      if (outcome.handled) {
        // Spam is the one case with no reply. The widget still needs a
        // stream, so it gets a neutral line rather than an empty bubble —
        // silence works on WhatsApp, but on a web page it reads as broken.
        const reply = outcome.reply ?? "Thanks for your message.";
        return withProductsHeader([], null, staticStream(reply));
      }
    } catch (err) {
      console.error(`[chatbot:website] categorisation failed: ${(err as Error).message}`);
    }

    // Multi-product quotation request ("quote me a 7800X3D, an RTX 5060, and
    // 32GB of RAM") — same detection/PDF-generation flow as WhatsApp
    // (quotation-flow.ts), just delivered differently: the website channel
    // has no document-attachment mechanism, so the PDF's public URL is
    // appended to the visible reply text instead of sent as separate media.
    // The DB-persisted copy of the reply (written inside tryHandleQuotationRequest
    // itself) intentionally stays link-free, so future LLM calls don't see —
    // and potentially repeat — a stale download URL.
    const quotationMsg: NormalizedMessage = { channel: "website", externalUserId: visitorId, text, timestamp: Date.now() };
    const quotation = await tryHandleQuotationRequest(quotationMsg, conversation.id);
    if (quotation) {
      const displayText = quotation.media ? `${quotation.text}\n\n${quotation.media.url}` : quotation.text;
      return withProductsHeader([], null, staticStream(displayText));
    }

    // API providers only — the OpenAI-compatible endpoint (primary) then
    // Gemini (fallback), matching llm/router.ts's order for the other
    // channels. No Ollama on this channel, unlike the WhatsApp/Messenger/
    // Instagram path's local-dev override in llm/router.ts.
    const llmConfig = getLlmApiConfig();
    const geminiConfig = getGeminiConfig();

    if (!geminiConfig && !llmConfig) {
      // Names only, never values — this is the log that tells you whether the
      // env vars actually reached the running deployment, which is the only
      // thing that can cause this branch.
      console.error(
        "[chatbot:website] no LLM provider configured. Seen: " +
          `LLM_API_KEY=${process.env.LLM_API_KEY ? "set" : "MISSING"}, ` +
          `LLM_BASE_URL=${process.env.LLM_BASE_URL ? "set" : "MISSING"}, ` +
          `LLM_MODEL=${process.env.LLM_MODEL ? "set" : "MISSING"}, ` +
          `TOGETHER_API_KEY=${process.env.TOGETHER_API_KEY ? "set" : "MISSING"}, ` +
          `GEMINI_API_KEY=${process.env.GEMINI_API_KEY ? "set" : "MISSING"}`
      );
      const fallback =
        "Sorry, live chat isn't configured right now. Please reach us on WhatsApp and we'll help you out.";
      await appendMessage(conversation.id, "assistant", fallback, "none");
      return withProductsHeader([], null, staticStream(fallback));
    }

    const [rawHistory, products] = await Promise.all([
      getRecentHistory(conversation.id),
      findRelevantProducts(text),
    ]);

    // getRecentHistory already includes the inbound message appended above,
    // and every provider below appends `text` again as the final user turn —
    // so without this drop each request sent the visitor's message TWICE in a
    // row. Besides the wasted tokens, back-to-back identical user turns make
    // the model read a fresh question as if it were being repeated. Same fix
    // as orchestrator.ts applies for the other channels.
    const history =
      rawHistory.length > 0 &&
      rawHistory[rawHistory.length - 1].role === "user" &&
      rawHistory[rawHistory.length - 1].content === text
        ? rawHistory.slice(0, -1)
        : rawHistory;
    const productContext = buildProductContext(products);
    let systemPrompt = productContext ? `${SYSTEM_PROMPT}\n\n${productContext}` : SYSTEM_PROMPT;
    const cards = toProductCards(products);

    // Full-build quotations reuse the configurator's own compatibility engine
    // (see build-recommender.ts) — the LLM never picks parts or prices
    // itself, it only explains a finished quote or asks for what's missing.
    const buildIntent = await detectBuildIntent(text, history);
    let buildQuote: BuildQuote | null = null;
    if (buildIntent.kind === "quote") {
      buildQuote = buildIntent.quote;
      systemPrompt = `${systemPrompt}\n\n${buildQuoteContext(buildIntent.quote)}`;
    } else if (buildIntent.kind === "needs_info") {
      const missing: string[] = [];
      if (!buildIntent.have.useCase) {
        missing.push("what they'll mainly use it for (gaming, video editing/streaming, workstation/CAD, or everyday use)");
      }
      if (!buildIntent.have.budget) {
        missing.push("their budget");
      }
      systemPrompt =
        `${systemPrompt}\n\nThe customer is asking for a custom PC build/quotation. Before recommending ` +
        `any parts, ask them conversationally for: ${missing.join(" and ")}. Keep it to one short friendly ` +
        `question. Do not propose specific parts, brands, or prices until you have both pieces of information.`;
    }

    // Sanitized here (not just on the live stream below) so the copy that
    // lands in conversation history — and gets fed back to the model as
    // context on the customer's next message — never reinforces markdown/emoji
    // it was told not to use. See text-sanitizer.ts for why this backstop
    // exists at all.
    // Set before deliberately cancelling the stream on a control sentinel:
    // those paths write their own acknowledgement, and the cancelled stream
    // now reports its partial text (see openai-compatible.ts cancel()), which
    // would otherwise land "NEEDS_HUMAN" in the transcript.
    let discardReply = false;

    const persist =
      (provider: string) => async (fullText: string, meta?: { partial?: boolean }) => {
        if (discardReply) return;
        const finalText = fullText
          ? stripFormatting(fullText)
          : "Sorry, I couldn't put a reply together — a team member will follow up shortly.";
        // Tagged so a truncated reply is identifiable in the admin inbox and
        // in the exports — it's what the visitor actually saw, but it may stop
        // mid-sentence.
        await appendMessage(
          conversation.id,
          "assistant",
          finalText,
          meta?.partial ? `${provider}:partial` : provider
        );
      };

    // Primary: the OpenAI-compatible endpoint, which streams natively — the
    // right default for this channel specifically, since a visitor watching
    // the widget sees tokens appear instead of waiting on a blank bubble for
    // the whole reply. createSanitizingTransform() strips markdown/emoji AND
    // any inline <think> chain-of-thought as it flows past (see
    // text-sanitizer.ts), so a reasoning model's internals never reach the
    // page even though nothing downstream could claw them back once sent.
    if (llmConfig) {
      try {
        const raw = await streamOpenAICompatReply(
          llmConfig,
          systemPrompt,
          history,
          text,
          persist(llmConfig.label)
        );

        // Inspect the opening before any of it reaches the visitor — the
        // control signals are always the first thing in the reply. Discarding
        // the stream here cancels it upstream, which deliberately skips the
        // persist callback so the sentinel never lands in the transcript.
        const { prefix, stream } = await peekStream(raw);

        if (modelWantsHuman(prefix)) {
          discardReply = true;
          await stream.cancel().catch(() => {});
          const askedAboutAProduct = products.length === 0;
          const ack = askedAboutAProduct ? CONFIRM_ACK_MESSAGE : HANDOFF_ACK_MESSAGE;

          if (await claimHandoff(conversation.id)) {
            await appendMessage(conversation.id, "assistant", ack, "handoff");
            await notifyTelegramEscalation({
              channel: "website",
              externalUserId: visitorId,
              text,
              conversationId: conversation.id,
              reason: askedAboutAProduct
                ? "Asked about a product that isn't in the catalogue — needs confirming"
                : "Assistant decided this needs a person",
            });
            await notifyAdminOfHandoff({ channel: "website", externalUserId: visitorId, message: text });
          }
          return withProductsHeader([], null, staticStream(ack));
        }

        if (modelGaveUp(prefix)) {
          discardReply = true;
          await stream.cancel().catch(() => {});
          const intro = menuIntro("model-gave-up", false);
          await appendMessage(conversation.id, "assistant", intro, "menu");
          return withProductsHeader([], null, staticStream(intro), { openMenu: true });
        }

        return withProductsHeader(cards, buildQuote, stream.pipeThrough(createSanitizingTransform()));
      } catch (err) {
        console.error(`[chatbot:website] ${llmConfig.label} failed, falling back to gemini: ${(err as Error).message}`);
        // Falls through to Gemini below.
      }
    }

    // Fallback: Gemini has no streaming provider wired up (see
    // llm/providers/gemini.ts — a single generateContent call), so its reply
    // arrives as one finished string and gets wrapped as a one-chunk stream
    // rather than typed out token-by-token.
    try {
      if (!geminiConfig) {
        throw new Error("Gemini not configured and the primary LLM endpoint failed or was unavailable.");
      }
      const fullText = await createGeminiProvider(geminiConfig).generate(systemPrompt, history, text);

      // Tier 3 — same sentinel contract as the other channels. Only checkable
      // on this non-streaming path: by the time a streamed reply reveals
      // itself the first tokens are already on the visitor's screen, so the
      // streaming provider instead relies on the model rarely emitting it
      // (and the sanitizer stripping it if it does).
      if (modelGaveUp(fullText)) {
        const intro = menuIntro("model-gave-up", false);
        await appendMessage(conversation.id, "assistant", intro, "menu");
        return withProductsHeader([], null, staticStream(intro), { openMenu: true });
      }

      await persist("gemini")(fullText);
      return withProductsHeader(cards, buildQuote, staticStream(stripFormatting(fullText)));
    } catch (err) {
      const fallback =
        "Sorry, I'm having trouble getting you an answer right now. A member of the Rig Builders team will follow up with you shortly.";
      await appendMessage(conversation.id, "assistant", fallback, "none");
      console.error(`[chatbot:website] stream failed: ${(err as Error).message}`);
      // Still show the cards/build we already found even if the LLM call itself failed.
      return withProductsHeader(cards, buildQuote, staticStream(fallback));
    }
  } catch (err) {
    // Something failed before we even got to the LLM call (e.g. Supabase
    // hiccup) — don't leave the widget hanging, and don't throw across the
    // API route boundary.
    console.error(`[chatbot:website] handleWebsiteMessage failed: ${(err as Error).message}`);
    return withProductsHeader(
      [],
      null,
      staticStream("Sorry, something went wrong on our end. Please try again in a moment, or reach us on WhatsApp.")
    );
  }
}
