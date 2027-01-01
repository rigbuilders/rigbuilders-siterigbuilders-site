# Rig Builders Ops Assistant — project handoff

**For: a dedicated Claude session building this.**
**From: the session that built the chatbot it watches.**

The owner asked for "a Jarvis" — voice control over the whole Rig Builders
ecosystem: create quotations and bills, report on email and messages, warn
about unanswered things, manage tasks. This document is the plan that request
turns into once you look at what the business actually needs and what already
exists.

**Read §1 before you design anything.** The brief and the right first build
are not the same thing, and the reason is in the data.

---

## 0. Do this first

1. Read `docs/CHATBOT_ARCHITECTURE.md` in full. It describes the system this
   assistant observes, and §6 is a list of real incidents that explain why
   this project exists.
2. Read `docs/ANDROID_APP_HANDOFF.md` §3 — the auth model, tables and REST
   endpoints described there are the same ones you'll use. Don't re-derive
   them.
3. Skim `lib/chatbot/insights.ts` — it already computes metrics and finds
   problem conversations. Parts of Phase 1 are closer to done than they look.
4. Ask the owner the questions in §9 before building. Several are blocking.

---

## 1. What to build, and why it isn't what was asked for

The request centres on voice and on *doing things* — make a bill, make a
quote. The evidence says the valuable half is elsewhere.

Three things that actually went wrong recently:

- The email webhook failed on **every single delivery** from the day it was
  switched on. Hostinger eventually stopped trying. Mail sat in the mailbox
  for **three weeks** while the toggle still read "Active". Nobody knew.
- Quotation PDF generation is failing in production right now. Customers who
  ask for a quote get an apology instead. Found by sending a test email, not
  by anyone noticing.
- WhatsApp webhook deliveries failed silently in the same way.

A voice assistant that creates bills would have caught none of these. One that
says, unprompted, *"your email webhook has failed 20 times in a row"* would
have caught all three. **The monitor is the product. Voice is an input method
you add later.**

There is a second reason, and it is the hard constraint on this whole project:

> **The business receives roughly two genuine customer enquiries per month.**

That number comes from reading the full conversation export: 43 conversations
across September–December, of which ~16 are WhatsApp system noise, ~8 are bare
greetings, one is supplier spam, and the remainder include repeats. August
shows 1,175 conversations but 1,126 of them are exactly two messages long with
textbook-perfect wording — seeded test data, not customers.

**Consequence you must design around: you cannot detect breakage from absence
of traffic.** "No messages in 24 hours" is a normal Tuesday here. Anomaly
detection over volume will produce nothing but false confidence. The monitor
must therefore be built on **active probes and state checks**, not on traffic
patterns. This is precisely why three weeks of dead email went unnoticed.

---

## 2. Phases

Ship each one before starting the next.

### Phase 1 — The monitor (build this first)
A scheduled job that checks whether the business's machinery is working and
raises a Telegram alert when it isn't. No voice, no writes, no UI.
**Done when** it would have caught the email outage on day one.

### Phase 2 — The daily brief
One Telegram message each morning: what came in, what is waiting on a human,
what is broken, what is overdue. Read-only.
**Done when** the owner stops opening the admin inbox to find out.

### Phase 3 — Ask it things (voice optional)
Natural-language questions over the same data. "Any unanswered emails?",
"What's waiting on me?", "How many enquiries this month?" Voice via Telegram
voice notes is the cheap way in (§6).
**Done when** answers are faster than looking it up.

### Phase 4 — Writes, always confirmed
"Quote for Rahul, 5070 and 32 gig" produces a **draft** that a human reads and
approves. Never a send without review (§7).

---

## 3. What already exists

**Data** (Supabase; full schema in `docs/ANDROID_APP_HANDOFF.md` §3.2):
`chatbot_conversations`, `chatbot_messages`, `sourcing_requests`,
`quotations`, `customers`, `orders`, `build_questions`, `message_categories`,
`chatbot_watched_numbers`, `chatbot_excluded_numbers`.

**The single most useful column: `chatbot_messages.provider`.** It records what
produced each assistant message. `provider = 'none'` is written **only when
something failed** — the LLM-not-configured fallback
(`website-stream.ts:314`) and the quotation PDF failure
(`orchestrator.ts:747`). `insights.ts:86` already treats it as a problem
marker. A count of `provider = 'none'` in the last 24h is a direct,
zero-instrumentation "the bot is failing" signal. Use it.

Other provider values worth knowing: `human`, `human-template`, `handoff`,
`menu`, `build-brief`, `high-value`, `quotation`, `quotation-pending`,
`vision-ack`, `<model>:partial` (a website reply cut off mid-stream).

**Alerting — already built, use it, don't reinvent it:**
- `notifyTelegramOpsFailure({ what, detail, context })` in
  `lib/chatbot/telegram.ts` — "FAILED — NOT RETRIED", for things no retry will
  fix. This is your alert channel.
- `notifyTelegramEscalation(...)` — customer-facing escalations.
- Telegram relay is two-way already: `app/api/webhook/telegram/route.ts`
  handles replies and commands, gated by a secret token header and a chat-id
  check.

**Probes already available:**
- `GET /api/webhook/email` → `{ ok, configured, debugMode }`. Public, no auth.
- `GET /api/admin/chatbot/llm-health?token=<META_VERIFY_TOKEN>` with
  `&stages=1`, `&whatsapp=1`, `&products=1`, `&inbox=1`, `&pipeline=1`.
  Token-gated, not bearer-gated.
- `POST /api/webhook/email` with `{"dryRun": true, ...}` runs the entire email
  pipeline including the model and returns the reply it *would* have sent,
  without mailing anyone. The best end-to-end canary available.

**Analysis:** `lib/chatbot/insights.ts` — `gatherMetrics(days)`,
`findProblemConversations(days, limit)`, `generateRecommendations(...)`.
Surfaced at `/admin/chatbot/insights` and
`GET /api/admin/chatbot/insights?days=30&recommend=1`.

---

## 4. Phase 1 in detail — the checks

Two kinds. **State checks** read the database. **Probes** actively exercise a
path. You need both; at this traffic volume probes matter more.

### State checks (cheap, run often)

| Check | Query | Alert when |
|---|---|---|
| Bot failures | `chatbot_messages` where `provider = 'none'` in last 24h | count > 0 |
| Customer waiting | conversations where the newest message is `role = 'user'` and older than 2h | any, outside sleeping hours |
| Stuck handoffs | `status = 'handed_off'` where newest message is `role='user'`, older than 12h | any |
| Unanswered email | channel `email`, newest message `role='user'`, older than 24h | any |
| Truncated replies | `provider LIKE '%:partial'` in last 24h | count > 0 |
| Sourcing stalled | `sourcing_requests` in `awaiting_distributor` or `awaiting_approval` > 48h | any |

### Probes (the ones that would have caught the real outages)

| Probe | How | Alert when |
|---|---|---|
| Email config | `GET /api/webhook/email` | `configured` false, or `debugMode` true — **debug mode silently swallows every email** |
| Email pipeline | `POST /api/webhook/email` with `dryRun: true` and a fixed synthetic enquiry | non-200, or the preview is empty / is the failure fallback |
| Chatbot stages | `llm-health?stages=1` | any stage fails or times out |
| WhatsApp token | `llm-health?whatsapp=1` | invalid |
| Quotation PDF | render a one-item quote and upload it | throws (**this is currently failing — see §8**) |

**Design the alerts so silence means healthy.** Do not send "all good" every
hour; it trains the owner to ignore the channel, which is the failure mode
this project exists to prevent. Send on **state change** — first failure, and
recovery. A daily brief (Phase 2) is the right place for routine status.

**Hostinger's own webhook delivery log is not queryable** as far as we know.
The `dryRun` probe tests our side only. If Hostinger stops *calling* us, the
state check "no email conversation in N days" is the only hint — and at this
traffic volume that's weak. Flag this honestly to the owner rather than
implying full coverage. Confirm whether the Hostinger API exposes delivery
status before promising it.

---

## 5. Infrastructure you must add

**There is no scheduler.** `vercel.json` contains only a `buildCommand`. No
cron jobs, no queues, no background workers.

**The account is on Vercel's Hobby plan, which allows cron but at most ONCE
PER DAY**, firing anywhere inside the scheduled hour. So Vercel's own cron
covers the daily brief and nothing else. (Vercel also marked Cron Jobs legacy
in Dec 2026 in favour of Vercel Schedules — check that product's per-plan
limits before assuming they match.)

**Design the endpoint so the trigger doesn't matter.** It should compute what
is due *right now*, be idempotent, and be safe to call twice or at irregular
intervals. Then the scheduler is swappable, and it can be hit by hand.
Frequency needs are modest: the sourcing SLA is 5 working hours, so every 30
minutes is ample and hourly is tolerable.

Options, in order of preference:

1. **Supabase `pg_cron` + `pg_net`** — already in the stack, free tier, no new
   vendor or trust boundary. `pg_cron` schedules; `pg_net` POSTs to the
   protected route. Keep the shared secret in **Supabase Vault**, not a plain
   settings row.
2. **GitHub Actions scheduled workflow** — free, and the schedule is
   version-controlled and reviewable, which the hosted options aren't. Two
   caveats: scheduled runs can be delayed several minutes, and **GitHub
   disables scheduled workflows in a repository with no commits for 60 days**
   — a silent failure once the repo goes quiet.
3. **cron-job.org** — free, minute granularity, quickest to set up. A third
   party holding a secret URL.
4. **UptimeRobot** — 5-minute pings, and doubles as uptime monitoring.
5. **Vercel cron** — keep it for the once-daily brief regardless of which of
   the above runs the frequent checks.
6. The Android app doing background checks — **not as the scheduler**. It dies
   when the phone sleeps, which is exactly when you need the alert. Firing a
   check when the app is *opened* is a fine extra, never the mechanism.

**Gate the cron route** with a secret (`CRON_SECRET` header, or Vercel's own
cron authentication). It is public HTTP otherwise and it both reads customer
data and sends Telegram messages.

**Note on `vercel.json`:** it currently pins
`"buildCommand": "npx prisma generate && next build --webpack"`. That
`--webpack` override has caused two production build failures; Turbopack is
the Next 16 default and handles both cases. Removing it is a pending
recommendation, not your call, but don't be surprised by it and don't break it
while adding `crons`.

---

## 5a. Where this surfaces — Telegram and the Android app

An Android console (`docs/ANDROID_APP_HANDOFF.md`) is being built in parallel
by another session. It is the natural long-term home for the brief and for
asking questions, but it does not exist yet and you must not block on it.

**The rule: compute once on the server, render twice.**

Build `GET /api/admin/ops/brief` returning the brief as **structured JSON** —
counts, lists, each item with a type, a severity, a human-readable line and
the `conversationId` it refers to. Then:

- **Telegram** formats that JSON into a text message. Works today, needs no
  app, and is where alerts already go.
- **The Android app** renders the same JSON as a screen, with each item
  tapping through to the conversation it names.

Do not let either client compute the brief itself. Two implementations of
"what counts as a customer waiting" will disagree, and the disagreement will
surface as the phone and Telegram telling the owner different things — at
which point both get ignored, which is the exact failure this project exists
to prevent.

Division of responsibility:

| Concern | Where it lives |
|---|---|
| Scheduling the checks | Server cron only (§5). Never the phone — it sleeps. |
| Deciding what's wrong | Server. One implementation. |
| Alerting | `notifyTelegramOpsFailure` today; FCM push once the app ships |
| Displaying | Telegram text now, app screen later, same JSON |
| Voice input | Telegram voice notes first (§6); on-device Android STT later |

Coordinate with the app session on the JSON shape **before** building it, and
tell them `/api/admin/ops/brief` is coming so they don't build a brief screen
against their own invented contract. Use bearer auth like every other
`/api/admin/*` route (`requireAdmin`), so the app needs no new auth path.

---

## 6. Voice — the realistic design

Voice is not the hard part. These are:

**Alphanumerics.** Speech-to-text is excellent at prose and poor at
"Ryzen 5 5600X", "DDR4 3200 CL16", "RTX 4060 Ti". The entire product
vocabulary is the category STT handles worst, and a quotation built from a
misheard model number is worse than no quotation. Mitigations: constrain to
the actual catalogue and fuzzy-match transcriptions against it; always show
the parsed result before acting; never accept a part number you cannot match.

**Numbers.** "Eighty-five thousand" vs "eight and a half thousand" is one
mishearing away from a wrong invoice. Any amount must be displayed for
confirmation, never acted on directly.

**Entity resolution.** Which Rahul? Which of his quotes? Design for the
assistant to ask — and accept that three spoken clarifications are slower than
typing, so voice should be used where it wins (hands busy, quick questions),
not everywhere.

**Cheapest viable path, using what exists:** Telegram supports voice notes.
`app/api/webhook/telegram/route.ts` currently handles `message.text` only. Add
a `message.voice` branch: fetch the file via Telegram's `getFile`, transcribe
it, and feed the text through the same path as a typed message. That is one
webhook change — no app work, no new infrastructure — and it answers within a
day whether talking to it is actually nicer than typing. If it isn't, you've
spent an afternoon instead of a quarter.

Transcription provider is an open question (§9). Telegram voice notes are
OGG/Opus. On Android, on-device STT is free and avoids sending audio anywhere,
which is the better choice for in-app use later.

---

## 7. Writes — the rule

**Nothing that reaches a customer or records money may be sent without a human
seeing the finished artefact first.** Voice has no undo.

The pattern: the assistant produces a **draft** — quotation, message, bill —
renders it in full, and a human approves. Voice is the input; the screen is
the safety net. This holds even when transcription is perfect, because
misunderstanding the *request* is as likely as mishearing it.

Specifically out of scope without explicit per-action approval: sending
customer messages, issuing or modifying invoices, anything touching payments,
and messaging the distributor (whose replies drive real purchasing).

Reuse existing paths rather than writing new ones — `quotation-flow.ts`,
`sourcing.ts`, `agent-reply.ts`, the admin API routes. Two code paths that
both decide what to tell a customer will diverge, and you'll discover the
divergence through a wrong price.

---

## 8. Known-broken things you will trip over

- **Quotation PDF generation fails in production.** The renderer itself is
  fine (verified: renders 510 KB standalone with real assets). The failure is
  either the three runtime HTTPS fetches it makes for fonts and logo, or the
  Supabase storage upload. There is a separate handoff for this. **Your
  quotation-PDF probe will fail until it's fixed — that's correct behaviour,
  not a bug in your monitor.**
- **The email backlog has never been processed.** Three weeks of mail arrived
  while the webhook was dead. Nothing has touched it. Replies to messages
  older than 7 days automatically get an apology prefix
  (`app/api/webhook/email/route.ts`), so the mechanism exists; the runner does
  not. This may land in your lap — ask.
- **Two other sessions are editing this repo** (Android app, quotation fix).
  Coordinate through the owner before changing shared files under
  `lib/chatbot/`.

---

## 9. Ask the owner before building

1. **What Vercel plan?** Decides cron frequency, which decides whether
   "customer waiting 2h" is even possible (§5).
2. **Quiet hours?** A 3am alert about a customer waiting is noise. Which hours
   should hold non-urgent alerts until morning?
3. **Transcription provider?** The LLM gateway is aicredits.in — does it offer
   Whisper? Otherwise: Groq, OpenAI, or on-device Android STT. Cost and
   privacy both matter; customer audio should not go somewhere unvetted.
4. **"Tasks" — what are they?** There is no task table and no task tool in the
   stack. Does this mean a new to-do list, or the implicit work already in the
   data (unanswered emails, stuck handoffs, pending sourcing)? The second is
   far more valuable and needs no new concepts.
5. **"Bills" — which system?** There are `quotations` and `orders` tables and
   PDF generation for quotes. Is "bill" an invoice against an order, and does
   a GST invoice already exist elsewhere in the ops pages?
6. **Who receives alerts?** Currently one Telegram chat. If two people need
   them, that's a config change and possibly a second chat id.

---

## 10. House rules

- Comments explain **why**, naming the real incident. `docs/CHATBOT_ARCHITECTURE.md`
  §6 is the catalogue; several entries read "this cost us customers".
- Non-essential work (alerts, logging) is wrapped so it can never break the
  thing it reports on. An alerting failure must not take down a customer
  reply.
- Migrations are idempotent and live in `security/`.
- Run `npx tsc --noEmit` before claiming anything works. If you touch message
  routing, run `npx tsx scripts/chatbot-decision-test.ts` too.
- Secrets live in Vercel env vars, never the repo. The service role key, the
  WhatsApp token and the Telegram bot token must never reach a client.
- Customer data — real names, numbers, addresses — is in every conversation.
  `chat-exports/` is gitignored for that reason. Don't add anything that
  writes customer data somewhere syncable.

---

## 11. The honest framing to keep in view

This business has no sales yet and roughly two enquiries a month. The monitor
is worth building because the owner has repeatedly lost time to systems
failing silently, and because it is cheap. It will not create demand.

If a choice arises between making this assistant cleverer and making it
reliably tell the truth about what's broken, choose the second every time.

---

*Written December 2026. If this contradicts the code, the code is right —
fix the document as you go.*
