# Rig Builders chatbot — architecture reference

Working reference for the whole assistant: how a message flows, where each
piece lives, what's set up, and the mistakes already made so they aren't made
again. Kept current as things change.

---

## 1. Channels

| Channel | Inbound | Outbound | Status |
|---|---|---|---|
| WhatsApp | Meta Cloud API webhook | Graph API, incl. interactive menus | Live |
| Website widget | `POST /api/chatbot/website` (streaming) | SSE stream to React | Live |
| Email | Hostinger Agentic Mail webhook | Resend | Live (Hostinger API in Beta) |
| Messenger | Meta webhook | Graph API | Code ready, not configured |
| Instagram | Meta webhook | Graph API | Code ready, not configured |
| Telegram | Ops only — alerts and replies, never customers | Bot API | Live |

Everything except the website runs through `orchestrator.ts`. The website has
its own entry point because it streams, but it calls the same logic.

---

## 2. Message flow

`lib/chatbot/orchestrator.ts` → `handleMessage()`. Order matters a great deal;
several bugs came from doing these in the wrong sequence.

1. **Find or create** user + conversation
2. **Persist the inbound message** — before anything that can fail, so a
   customer's words are never lost
3. **Alert** — Telegram (primary) and web push
4. **Watchlist** check
5. **`handed_off`?** → return null, stay silent
6. **Excluded?** → return null
7. **Automated sender?** (`looksAutomated`) → return null, stay silent
8. **Menu tap** (`msg.replyId`) → resolve and advance, no model call. Brief
   answers (`brief::…`) are split off *first* and go to the questionnaire
9. **Image?** → send "taking a look", describe with Gemma, add to context
10. **High-value (₹2 lakh+)** → ask for a mobile/email, promise a call-back
11. **Menu fallback tiers 1 & 2** — greeting, or unreadable content. Both free
12. **Handoff keywords** → escalate
13. **Categorise** — ten categories, may reply from a template or stay silent
14. **Quotation flow** — named parts → PDF or distributor sourcing
15. **Build brief** — vague build request → questionnaire
16. **History + product lookup** → system prompt
17. **LLM call**
18. **`NEEDS_HUMAN`** → escalate with a loud alert
19. **`NEEDS_MENU`** → open the menu (tier 3)
20. **Product card** if the reply names one product

Internal contacts (distributor, approver) are intercepted in the webhook route
*before* any of this — see §6.

---

## 3. Where things live

**Core loop**
- `orchestrator.ts` — the sequence above
- `website-stream.ts` — website equivalent, streaming
- `conversation-store.ts` — users, conversations, messages, `claimHandoff`

**Understanding the message**
- `categorizer.ts` / `category-actions.ts` — the ten categories
- `menu-trigger.ts` — when to show the menu instead of answering
- `product-knowledge.ts` — catalogue lookup and grounding
- `vision.ts` — image description (Gemma 3 12B)

**Guided menu**
- `guided-menu.ts` — the tree, plain data, shared by all channels
- `menu-data.ts` — catalogue-driven steps (brands, sockets, products)
- `menu-state.ts` — position, for stateless channels
- `whatsapp-menu.ts` — renders to buttons/lists

**Quoting**
- `quotation-flow.ts` — named parts → PDF
- `build-questions.ts` / `build-brief.ts` / `build-brief-flow.ts` — the
  questionnaire, admin-editable
- `build-recommender.ts` — compatibility engine, shared with the configurator
- `high-value.ts` / `high-value-flow.ts` — ₹2 lakh+ enquiries: capture a
  contact, promise a call-back, alert; no automatic quote
- `quote-routing.ts` — alerts for unmatched parts and finished briefs
- `sourcing.ts` / `internal-inbound.ts` — the distributor round-trip

**Delivery**
- `adapters/` — whatsapp, messenger, instagram, meta-graph-client
- `telegram.ts` — ops alerts and the reply relay
- `agent-reply.ts` — one human reply, dispatched to any channel
- `llm/` — router + providers (openai-compatible, gemini, ollama)

**Admin**
- `/admin/chatbot` — inbox per channel
- `/admin/chatbot/questions` — edit the questionnaire
- `/admin/chatbot/insights` — metrics and recommendations
- `/api/admin/chatbot/llm-health` — the diagnostic endpoint (see §7)

---

## 4. Migrations

All idempotent; safe to re-run.

| File | Adds |
|---|---|
| `chatbot_media.sql` | `media_url`, `media_type` on messages; storage bucket |
| `chatbot_push_subscriptions.sql` | Web push devices |
| `chatbot_menu_state.sql` | `menu_state` on conversations |
| `chatbot_build_questions.sql` | `build_questions` + `build_brief` |
| `chatbot_message_categories.sql` | `message_categories` |
| `telegram_links.sql` | Telegram message → conversation map |
| `chatbot_sourcing.sql` | `sourcing_requests` |

Verification query that reports anything missing is in the session notes; it
reads only the catalog so it's safe whatever state the database is in.

---

## 5. Configuration

Full table in `security/ENV_VARS.md`. The ones that matter most:

- `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` — aicredits, gpt-oss-120b
- `LLM_MAX_TOKENS` — **2500**; see §6
- `LLM_VISION_MODEL` — `google/gemma-3-12b-it`
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`
- `EMAIL_WEBHOOK_SECRET` — Hostinger sends it as `Authorization: Bearer`
- `DISTRIBUTOR_PHONES` / `APPROVER_PHONES` — excluded from the customer flow
- `ADMIN_EMAIL_ALERTS=off` — Telegram covers it

---

## 6. Hard-won gotchas

Each of these cost real time or real customers. They are not hypothetical.

**Reasoning tokens count against `max_tokens`.** A tight cap doesn't produce a
short reply, it produces an *empty* one — the model spends the budget thinking,
gets cut off, and returns blank content you're still billed for. Symptom:
credits deducted, customer sees nothing.

**`data: [DONE]` is terminal.** Treating it as a line to skip and waiting for
the connection to close hangs for 60 seconds until the function is killed. Some
gateways hold the connection open after it.

**Control sentinels must be caught before streaming.** `NEEDS_HUMAN` was
streamed to customers as literal text because the checks existed only on the
non-streaming path. The fix peeks the first 48 characters before forwarding
anything.

**Concurrent messages race on handoff.** Two messages a second apart both read
status `active` and both send the apology. `claimHandoff()` makes the update
itself the lock.

**Meta batches webhooks.** Adapters read `entry[0]` only, so simultaneous
customers were silently dropped. The route fans the payload out.

**WhatsApp cannot message a number unprompted.** Free-form sends only work
inside the 24-hour window the customer opens; anything else needs an approved
Message Template. This is why ops alerts go to Telegram.

To message a new contact from `/admin/chatbot/whatsapp`, use **New chat** —
it sends an approved template, creates the conversation, and marks it handed
off so the bot doesn't answer the reply mid-conversation. The window itself
lives in `reply-window.ts` (one source of truth, covering Messenger and
Instagram too); templates and phone normalisation live in
`whatsapp-outbound.ts`. Listing approved templates needs
`WA_BUSINESS_ACCOUNT_ID` — without it the UI falls back to typing the
template name by hand.

**The catalogue is the only thing that exists.** The model invented an
"RTX 4060 10 GB", placed it in product lines, and gave out a fabricated phone
number. The prompt now states that anything absent from the injected catalogue
block is unknown, and real contact details are hardcoded.

**Internal numbers must never reach the customer pipeline.** Otherwise the
distributor's "rx 550 available, 8500" gets greeted and sold a gaming PC.

**`web-push` needs `serverExternalPackages`.** It's CommonJS with dynamic
requires; bundling it breaks the whole webhook route at module load.

**The `--webpack` build override has caused two failures** (next/font, then
`@react-pdf/renderer` ESM). Turbopack is the Next 16 default and handles both.

**Dependencies drift.** `package.json` uses `^` ranges, so a fresh build can
pull a new Next minor and break unrelated things.

The six below were found by reading `chat-exports/chats.csv` (2,794 rows, all
channels, to 15 Dec 2026) rather than by anyone reporting them — which is the
argument for doing that export regularly. See §8.

**Reply-id namespaces collide.** `brief::<key>::<option>` was decoded by the
menu engine, which didn't recognise node `brief`, called the tap stale and
re-rendered the root menu. Every single questionnaire answer bounced the
customer back to the start; `parseBriefReplyId` existed but was never called.
Anything that adds a new reply-id prefix must be split off before
`handleMenuTap`.

**The categoriser ran before the handoff check.** "I'd like to talk to a member
of the team" was classified `other` and answered with a generic
acknowledgement — no handoff, no alert, no pause. An explicit request for a
person beats a classifier's opinion about the topic, so the handoff check now
comes first.

**A cancelled stream used to persist nothing.** Visitor reads the reply, closes
the tab, `onComplete` never fires, and the conversation holds a customer
question with no answer under it. Worse than the missing record: the next
message replayed a history where we appeared never to have replied, so the
model answered the old question again. `cancel()` now reports the partial text
and the caller stores it tagged `<provider>:partial`.

**Two bots will talk forever.** An Amazon auto-responder and this assistant
traded 32 messages on 15 Oct, each one a paid call, neither able to read the
other. `looksAutomated()` matches the phrases that only appear in machine mail
("reply with STOP", "we are unable to understand your response") and returns
silence.

**Progress counters.** `answered` counts only real question keys, so the `-1`
that compensated for the pending marker was wrong — budget and processor both
showed "(3 of 6)".

**A webhook must answer before it works.** The email route did the whole
pipeline — orchestrator, LLM call, Resend send — before returning 200. That is
tens of seconds; Hostinger waits about one. Every delivery since the day it
was switched on was marked Fail, durations clustered at ~1000ms, error "0 —
your endpoint didn't respond" (no HTTP status at all, because we were still
thinking). Hostinger then stopped attempting delivery entirely while its
toggle still read Active, so mail landed in the mailbox for three weeks with
nothing even tried. Fixed by acknowledging immediately and processing in
`after()`. The cost is that nothing is ever redelivered, so every failure path
now ends in a Telegram ops alert — that alert is the only retry left.

**Greetings are not all English.** "Hi lo" was classified `other` and answered
generically instead of being greeted. `NO_INTENT` now carries the Hinglish
forms, and a trailing honorific ("ji", "bhai", "sir") is stripped before the
lookup so each greeting needs one entry, not six.

---

## 7. Diagnosing

`/api/admin/chatbot/llm-health?token=<META_VERIFY_TOKEN>` — add any of:

- `&stages=1` — walks the pipeline step by step with per-step timeouts, naming
  whichever one blocks
- `&products=1&term=ryzen` — catalogue search with and without the
  `listing_status` filter, plus every distinct status value
- `&inbox=1` — last 15 messages with channel and conversation status
- `&whatsapp=1` — validates the access token against the Graph API
- `&push=1` / `&testpush=1` — push config, and fires a real notification
- `&pipeline=1&message=...` — runs the real website pipeline end to end

Built because a total outage was being diagnosed by guesswork. The staged mode
in particular turns "it's broken" into "stage 7 times out".

Useful log markers: `[webhook:whatsapp] inbound from` and `reply sent to` —
inbound present and reply absent means the fault is ours.

### Routing test

```
npx tsx scripts/chatbot-decision-test.ts
```

Runs ~38 real customer messages through the same predicates as the
orchestrator, in the same order, and prints the route each one takes. No model
call, no database, about a second to run — so there is no excuse for deploying
a routing change without it.

It earned its keep immediately, catching two bugs that the code review of the
same change had missed:

- `"i need a build above 2 lakhs"` — the message the high-value path was built
  for — matched no build-request pattern, because `/build (me|a|my)/` wants
  "build" as a verb and `/need a (pc|rig|…)/` never listed it as a noun.
- `"I'd like to talk to a member of the team"` matched no handoff pattern at
  all. Moving the handoff check ahead of the categoriser was necessary but not
  sufficient: an earlier check that doesn't match is still no check.

Both would have looked fixed in production until someone read the transcripts
again. When a conversation goes wrong, add the message as a case with the route
it should have taken, then fix it.

---

## 8. Exporting conversations for analysis

Metrics show *that* something is wrong; transcripts show *what*. Nearly every
real bug here was found by reading an exchange, not a number — the bot asking
one customer for their phone four times, the invented RTX 4060, the fabricated
support line.

Export to a local file (PowerShell, from the repo root):

```powershell
mkdir chat-exports -Force
Invoke-WebRequest `
  -Uri "https://www.rigbuilders.in/api/admin/chatbot/export?token=<META_VERIFY_TOKEN>&days=30" `
  -OutFile "chat-exports/latest.md"
```

Options: `&days=90`, `&channel=email`, `&problems=1` (only conversations that
failed, escalated, were abandoned or ran long), `&redact=1` (masks phone
numbers and emails).

Every reply is tagged with the path that produced it — a model name,
`handoff`, `menu`, `none`, `human`, `category:<key>`. That tag usually
explains a bad exchange on its own: `none` means both providers failed,
repeated `menu` means the bot never understood.

**`chat-exports/` is gitignored and must stay that way.** These files contain
real names, phone numbers and addresses. Use `&redact=1` for anything leaving
the machine.

---

## 9. Known gaps

- **Order status lookup** — the category exists and alerts, but no database
  lookup is wired, so it falls through to the assistant which can't read the
  orders table
- **Website brief questions render as plain text**, not tappable chips;
  WhatsApp gets real buttons
- **Category editor page** not built — table is ready, UI would copy
  `/admin/chatbot/questions`
- **Hostinger `bodyUrl`** — long emails arrive without an inline body and need
  a Mail API fetch
- **WhatsApp template** for messaging the distributor first, unapproved
- **"Updated quotation"** records the approver's decision but doesn't yet send
  replacement parts back to the distributor
- **n8n folder** retained as an IMAP fallback while Agentic Mail is in Beta;
  deletable once the webhook has handled real mail for a few days
- **High-value contacts aren't stored as fields** — the phone/email captured
  for a ₹2 lakh+ lead goes into the Telegram alert and the transcript, but
  there's no leads table to work from
- **The ₹2 lakh threshold is a constant** (`high-value.ts`), not admin-editable
  like the questionnaire is
