# Rig Builders Console — Android app handoff

**For: a fresh Claude session that will build the app.**
**From: the session that built the chatbot backend it talks to.**

You are building a native Android app that replaces `/admin/chatbot` as the
primary way Rig Builders answers customers. Everything it needs on the server
side already exists and is in production. Your job is the app, plus a small,
clearly-bounded set of backend additions listed in §4.

---

## 0. Do this first

Before writing any Kotlin:

1. Read `docs/CHATBOT_ARCHITECTURE.md` in this repo, all of it. It is the
   reference for how messages flow and why. This document does not repeat it.
2. Read these files — they define every contract the app depends on:
   - `lib/adminAuth.ts` — how the API authenticates callers
   - `app/api/admin/chatbot/conversations/route.ts` — the inbox list shape
   - `app/api/admin/chatbot/conversations/[id]/route.ts` — thread + status
   - `app/api/admin/chatbot/conversations/[id]/reply/route.ts` — sending
   - `components/admin/ChannelChatDashboard.tsx` — the UI you are replacing;
     it already solved the mobile layout, so read it before redesigning
   - `lib/chatbot/types.ts` — the domain types, worth mirroring in Kotlin
3. Ask the user for Supabase project URL + anon key, and whether a Firebase
   project exists yet. Do not guess these.

Do not start by scaffolding a project. Start by getting one authenticated
request to `/api/admin/chatbot/conversations` returning real data from a
phone, because that single request proves auth, networking and the data
contract at once, and everything else is downstream of it.

---

## 1. Why this app exists

The business was missing customers. WhatsApp enquiries arrived while nobody
was looking at a laptop; by the time anyone saw them the customer had bought
elsewhere. The stopgaps — web push to an installed PWA, then Telegram alerts
with two-way reply — both work, but each has a failure mode: the PWA's
notifications are unreliable across Android OEMs, and Telegram means depending
on a third-party app staying installed and logged in, with a cramped reply
surface.

**So the measure of success is not features. It is: when a customer messages,
does the phone reliably light up, and can the message be answered in under
thirty seconds, one-handed, from the notification.** Build every decision
against that sentence. A beautiful inbox that misses one notification in
twenty is a failure; an ugly one that never misses is a success.

A secondary goal: the owner currently reads customer conversations through
Telegram alerts, which show one message at a time with no thread context. The
app should make "what has this customer already been told?" a one-tap answer.

---

## 2. Decisions already made

These were chosen deliberately with the user. Do not relitigate them without
telling the user why.

| Decision | Choice | Reasoning |
|---|---|---|
| Language/UI | **Kotlin + Jetpack Compose** | Background reliability and notification behaviour are the product. Native is the only option that gives full control of WorkManager, foreground services and FCM priority. |
| Data reads | **Supabase client directly, with Realtime** | `chatbot_conversations` and `chatbot_messages` are already in the `supabase_realtime` publication with an RLS SELECT policy (see `security/chatbot_watchlist_and_realtime.sql`). Instant updates, no polling, no battery drain. |
| Data writes | **Through the existing Next.js API** | All Graph API send logic, the handed-off status change, and media upload live in `/api/admin/chatbot/*`. Duplicating them in the app would mean two places to get the WhatsApp rules wrong. |
| Notifications | **FCM, added alongside Telegram and web push** | Telegram stays as the fallback. Do not remove either until FCM has proven itself over real traffic for at least a week. |
| Scope | All four feature groups (§5) | Inbox/reply, media, sourcing approvals, and the admin extras. Phased, but all in scope. |

---

## 3. The system you are talking to

Production is a Next.js 16 app on Vercel at `rigbuilders.in`, with Supabase
(Postgres + Auth + Storage) behind it. Four customer channels feed one
pipeline: WhatsApp (Cloud API), the website widget, Messenger and Instagram
(both coded but not yet connected), plus email via a Hostinger webhook.

### 3.1 Authentication — the important part

`requireAdmin()` in `lib/adminAuth.ts` validates a **Supabase Auth access
token** sent as `Authorization: Bearer <token>`, then checks the email against
`ADMIN_EMAILS`. This is the key architectural fact for you:

**One Supabase sign-in gives the app everything.** The same access token
authenticates the Supabase client (for Realtime reads, where RLS checks
`auth.jwt() ->> 'email'`) *and* the REST calls to `/api/admin/chatbot/*`. You
do not need a second auth system, an API key, or a custom session.

So: `supabase.auth.signInWithPassword(...)`, keep the session, attach
`session.accessToken` as the bearer on every API call, and let the
supabase-kt client handle refresh. Tokens expire in an hour by default — a
401 must trigger a refresh and one retry, not a logout. An app that signs the
owner out at 2am because a token lapsed is an app that misses a customer.

> **Multi-user is a real blocker, flag it early.** The Realtime RLS policy
> hardcodes a single admin email, and `ADMIN_EMAILS` defaults to that same
> one address. If more than one person will use the app, both must change:
> the policy in `security/chatbot_watchlist_and_realtime.sql` (to an `in
> (...)` list or a staff-table lookup) and the `ADMIN_EMAILS` env var. The
> comment in that migration says the two are not linked — believe it. Ask the
> user who needs access before you build the login screen.

### 3.2 Tables

Read-only from the app via Supabase; written by the server.

**`chatbot_users`** — `id`, `display_name`, `channel_identities` (jsonb:
`{"whatsapp": "919812345678"}`), `created_at`. One row per person per
identity map; the same human on two channels is currently two users.

**`chatbot_conversations`** — `id`, `user_id`, `channel`, `status`,
`build_brief` (jsonb), `created_at`, `updated_at`.
`status` is `active` | `handed_off` | `closed`:
- `active` — the bot answers automatically
- `handed_off` — **the bot is silent**; a human owns this conversation
- `closed` — archived

`handed_off` is the single most important field in the app. It is set
automatically when a customer asks for a person, when the model escalates,
and *whenever a human replies from the admin API*. It is cleared by setting
status back to `active` (the Telegram relay exposes this as `/resume`). A
conversation stuck in `handed_off` that nobody is watching is a customer
getting silence — surface it prominently.

**`chatbot_messages`** — `id`, `conversation_id`, `role` (`user` |
`assistant` | `system`), `content`, `provider`, `media_url`, `media_type`
(`image` | `document`), `created_at`.

`provider` tells you who or what produced an assistant message, and the app
should render these differently:
- `human` — sent by a person from the admin API
- `menu`, `build-brief`, `high-value`, `handoff`, `vision-ack` — scripted
- an LLM label (e.g. the configured model name) — generated
- `<label>:partial` — a website reply that was cut off mid-stream

**`sourcing_requests`** — the distributor round-trip. `id`,
`conversation_id`, `customer_channel`, `customer_external_id`,
`requested_parts` (jsonb array), `brief` (jsonb), `distributor_reply` (raw
text, kept verbatim), `parsed_items` (jsonb: `requested`, `offered`,
`brand`, `price`, `is_substitution`), `status`, timestamps. Status values:
`awaiting_distributor` → `needs_brand` → `awaiting_approval` → `approved` |
`revision_requested` → `closed`.

**`message_categories`** — `key`, `heading`, `description`, `reply_template`,
plus flags. The classifier's accuracy *is* the `description` text.

**`build_questions`** — the six-question build questionnaire, admin-editable.
`brief_key` is immutable once live. (Note the table is `build_questions` and
the categories table is `message_categories`, both without the `chatbot_`
prefix the migration filenames carry — don't infer table names from
filenames.)

**`chatbot_watched_numbers`** / **`chatbot_excluded_numbers`** — alert-always
and never-auto-reply lists. Both `(channel, external_user_id)` unique.

**`admin_push_subscriptions`** — existing web-push endpoints. Your FCM device
tokens go in a *new* table beside it (§4.1), not in it; the shapes have
nothing in common.

### 3.3 Realtime

```
chatbot_conversations, chatbot_messages  →  publication supabase_realtime
```

Subscribe to INSERT on `chatbot_messages` for live thread updates, and to
UPDATE on `chatbot_conversations` for status changes and inbox reordering.

**Realtime is not a notification system.** It only delivers while a socket is
open, which Android will not keep alive in the background. Realtime is for
when the app is on screen; FCM is for when it is not. Do not try to make
either do the other's job — that mistake is how the current PWA ended up
unreliable.

### 3.4 REST endpoints

All require `Authorization: Bearer <supabase access token>`. All live under
`https://www.rigbuilders.in`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/admin/chatbot/conversations?channel=whatsapp` | Inbox list, newest first, capped at 200. Returns `id`, `channel`, `status`, `updatedAt`, `createdAt`, `externalUserId`, `displayName`, `lastMessage` |
| GET | `/api/admin/chatbot/conversations/:id` | Full thread, oldest first, plus the conversation and user |
| PATCH | `/api/admin/chatbot/conversations/:id` | `{ status }` — pause or resume the bot |
| POST | `/api/admin/chatbot/conversations/:id/reply` | `{ text }` — send. **Also sets `handed_off`** |
| POST | `/api/admin/chatbot/conversations/:id/send-media` | multipart: `file`, optional `caption`. Max 16 MB |
| GET/POST/PATCH/DELETE | `/api/admin/chatbot/questions` and `/questions/:id` | Questionnaire CRUD. `briefKey` must match `^[a-z0-9_]+$` |
| GET | `/api/admin/chatbot/insights?days=30&recommend=1` | Metrics always; `recommend=1` costs an LLM call |
| GET/POST/DELETE | `/api/admin/chatbot/watched-numbers`, `/excluded-numbers` | The two lists |
| GET | `/api/admin/chatbot/llm-health?token=…&stages=1` | Diagnostics. Token-gated, not bearer-gated — see §7 |

The inbox list returns the full message array per conversation and reduces it
to `lastMessage` server-side. It is not paginated. At current volume (~2,800
messages total) this is fine; if the app shows a "load more", the endpoint
needs a cursor first.

### 3.5 Storage

Public bucket `chatbot-media`. Inbound customer media is re-hosted here by
`lib/chatbot/inbound-media.ts`; outbound media is uploaded here and the public
URL handed to Meta, who fetch it themselves. Public read, service-role write.

Images in a thread are plain HTTPS URLs — load them with Coil, no auth header
needed. Note that **the bucket is public**: anyone with a URL can read a
customer's uploaded document. That is a deliberate trade for Meta's fetch
model, not an oversight, but do not add anything new to it.

---

## 4. Backend work this app needs

Do these in this repo, in TypeScript, matching the house style (see §8). They
are prerequisites, not optional extras.

### 4.1a Firebase: two different credentials, don't conflate them

FCM needs **two separate files**, created once by the owner in the Firebase
console. They are not interchangeable and they live in different places:

| File | Where it goes | What it is |
|---|---|---|
| `google-services.json` | In the Android app, at `app/google-services.json` | Client config. Tied to the **Android package name**, so the package name must be decided *before* it can be generated. Not secret, but not useful to anyone either. |
| Service account private key (JSON) | A **Vercel environment variable**, server-side only | Lets the backend mint an OAuth token and call FCM. Firebase console → Project settings → **Service accounts** → Generate new private key. **This is a secret.** It must never enter the repo or the APK. |

Server sends then go to
`https://fcm.googleapis.com/v1/projects/<PROJECT_ID>/messages:send`, with a
Bearer token minted from that service account for the
`https://www.googleapis.com/auth/firebase.messaging` scope. The old legacy
server key / `fcm.googleapis.com/fcm/send` endpoint is deprecated — do not
use any tutorial that mentions a "server key".

Store the key as a single-line JSON string in an env var (e.g.
`FCM_SERVICE_ACCOUNT_JSON`) and parse it at runtime, matching how the other
secrets in `lib/chatbot/config.ts` are handled. On Vercel, mark it for
Production and Preview, and never log it — the Hostinger token incident
(a bearer token printed in full to the logs) is the precedent for why.

**Order of operations:** decide the Android package name → owner creates the
Firebase project and registers an Android app with that exact package name →
owner downloads both files → then build §4.1. Getting the package name wrong
means regenerating `google-services.json`, so agree it with the owner first
and write it down.

### 4.1 FCM device registration + send

- Migration: `security/admin_fcm_devices.sql` — `id`, `token` (unique),
  `admin_email`, `device_label`, `platform`, `created_at`, `last_seen_at`.
  RLS enabled, no policies (service-role only), matching
  `admin_push_subscriptions`.
- `POST /api/admin/push/device` (bearer-gated, mirror
  `app/api/admin/push/subscribe/route.ts`) — upsert on token. Also a DELETE
  for sign-out.
- Extend `lib/chatbot/push-notify.ts`: send FCM alongside web push from the
  same `notifyAdminOfNewMessage` call. **Every channel must keep working if
  one fails** — the existing code already wraps notification sends so a
  failure cannot block a customer reply. Preserve that.
- FCM messages must be **high priority** with a `data` payload (not
  `notification`), so the app constructs the notification itself and can
  attach reply actions. Include `conversationId`, `channel`,
  `externalUserId`, `displayName`, a truncated preview, and `mediaUrl`.
- Prune tokens on `UNREGISTERED`/`NOT_FOUND` responses, as the web-push path
  already does for `410 Gone`.

### 4.2 Sourcing endpoints

The distributor approval flow exists only as Telegram commands
(`lib/chatbot/sourcing.ts`, `app/api/webhook/telegram/route.ts`). The app
needs REST equivalents:

- `GET /api/admin/chatbot/sourcing?status=awaiting_approval`
- `POST /api/admin/chatbot/sourcing/:id/approve` → the "Send" path
- `POST /api/admin/chatbot/sourcing/:id/revise` → "give the updated quotation"

**Call the existing functions in `sourcing.ts`. Do not reimplement the
decision logic.** Two code paths that both decide what to tell a distributor
will diverge, and the divergence will be discovered by sending a customer the
wrong price.

### 4.3 Delivery status

WhatsApp posts `sent`/`delivered`/`read`/`failed` to the webhook, and
`app/api/webhook/[channel]/route.ts` currently only **logs** them. For ticks
in the app, store them: add `wa_message_id` and `delivery_status` to
`chatbot_messages`, capture the id returned by the Graph API on send, and
update on each status callback.

This is the lowest-priority item here, and it is genuinely optional — but
decide explicitly rather than half-building it. A tick that is sometimes
wrong is worse than no tick.

### 4.4 The out-of-window problem

**Read this twice; it is the biggest trap in the whole project.**

The WhatsApp Cloud API will not let a business send a free-form message to a
number whose last inbound message is more than 24 hours old. Outside that
window, only a pre-approved Message Template can be sent, and it is billed.

Right now, `POST .../reply` passes the Graph API's error straight through as a
500 with a message string. In a browser that shows up as a failed request the
admin can see. **On a phone, a reply that silently fails is a lost customer
who thinks they were answered.** So:

- The app must show the window state **before** the user types: compute hours
  since the newest `role: "user"` message and display a clear banner on the
  thread ("Free replies closed 3h ago — template only").
- The reply route should return a structured, machine-readable error
  (`{ error, code: "outside_24h_window" }`) rather than a raw Graph string,
  so the app can react rather than displaying API noise.
- When a template send path is added (`QUOTE_ALERT_TEMPLATE` shows the
  pattern), expose it as an explicit, separately-labelled action. Never make
  it an automatic fallback — it costs money per send and the user must choose
  it knowingly.

---

## 5. What to build, in order

Ship each phase as something installable and actually used before starting the
next. The user has a Samsung S24 FE and a OnePlus Nord CE3 Lite; test on real
hardware, not only an emulator — the OEM differences in §6.2 do not reproduce
on an emulator.

### Phase 1 — Prove the pipe
Sign in with Supabase. One screen: the inbox list from the API. Pull to
refresh. Nothing else. **Done when** it shows real conversations on a real
phone over mobile data.

### Phase 2 — Read and reply
Thread view, oldest-first, with the message styling from §3.2's `provider`
list. Send text. Pause/resume the bot. Realtime subscription so a new message
appears without a refresh. Optimistic send with a clear failed state and a
retry — never a silent failure. **Done when** a real customer conversation is
handled end to end from the phone.

### Phase 3 — Notifications
FCM, high priority, with a direct-reply action in the notification itself
(`RemoteInput`), so answering takes one tap and no app launch. Battery
optimisation exemption prompt. Per-channel notification channels so WhatsApp
can be louder than the website widget. **Done when** a message sent to the
business number wakes a locked, idle phone within seconds, repeatedly, on
both handsets.

### Phase 4 — Media
View inbound images and documents; send from camera, gallery and file picker
via the existing multipart route. Respect the 16 MB cap client-side with a
real error message, not a failed upload.

### Phase 5 — Sourcing approvals
List `awaiting_approval` requests, show requested vs offered with
substitutions marked and prices visible, approve or request a revision. This
is the flow currently done by replying "Send" in Telegram.

### Phase 6 — Admin extras
Insights, the six-question editor, watched and excluded numbers. These are
screens over endpoints that already exist; mostly plumbing.

---

## 6. Reliability — the part that decides whether this works

### 6.1 Offline and failure behaviour
- Queue outbound messages in Room and flush with WorkManager, with retry and
  backoff. A reply typed in a lift must send when signal returns.
- Make queued sends **idempotent** — a client-generated id on the request, so
  a retried send after an ambiguous timeout cannot double-message a customer.
  The reply route needs a matching dedupe check; add it in §4.
- Cache threads locally so the app opens to content, not a spinner.
- Never show a sent message as delivered until the server confirms it.

### 6.2 Android will kill your app
This is why native was chosen; use the control it gives you.
- Request battery-optimisation exemption explicitly, and explain why.
  Samsung's One UI is aggressive, and OnePlus's OxygenOS is worse — both will
  freeze a background app within days without it.
- FCM **high priority** data messages, so delivery survives Doze.
- Verify after the phone has been idle overnight. A notification path that
  works for ten minutes after install and fails on day three is the exact
  failure the PWA already had, and shipping it again would waste the whole
  effort.
- Add a visible "notifications last verified" check in the app, so a silent
  failure is discoverable without a customer complaint.

### 6.3 Don't trust the happy path
- Token expiry → refresh and retry, never sign out.
- 24-hour window → §4.4.
- A conversation left `handed_off` → show a persistent count of threads
  awaiting a human reply. The bot is silent on every one of them.
- Media URLs can 404 if a bucket object is removed; show a placeholder rather
  than an exception.

---

## 7. Security rules — non-negotiable

1. **The Supabase service role key must never appear in the APK, the repo, or
   any build config.** It bypasses all RLS. The app uses the **anon key**
   plus a signed-in user's token, nothing else. If a task seems to need the
   service key client-side, the answer is a server endpoint, not the key.
2. **No `META_VERIFY_TOKEN` in the app.** `llm-health` is gated by that token
   rather than a bearer; if the app needs diagnostics, add a bearer-gated
   endpoint. Do not ship the token to a client.
3. **No WhatsApp access token, LLM API key, or Telegram bot token in the
   app.** All sends go through the server.
4. Store the Supabase session in `EncryptedSharedPreferences`.
5. Customer data — real names, phone numbers, addresses — is in every thread.
   No analytics SDK that captures screens or message content. No crash
   reporter that attaches message bodies.
6. `chat-exports/` in this repo is gitignored because it holds real customer
   data. Do not add an app feature that writes exports anywhere syncable.
7. If a notification preview shows message content on the lock screen, make
   it a setting. The default should be the channel and sender, not the text.

---

## 8. House style for backend changes

The user reviews these. Match what is already there:
- Comments explain **why**, not what, and name the real incident that caused
  the code to exist. `docs/CHATBOT_ARCHITECTURE.md` §6 is the catalogue of
  those incidents; several read "this cost us customers".
- Non-essential work (alerts, logging, analytics) is wrapped in try/catch so
  it can never be the reason a customer gets silence. Keep that invariant.
- Migrations are idempotent (`create table if not exists`, `drop policy if
  exists`) and live in `security/`.
- Run `npx tsc --noEmit` before claiming anything works, and
  `npx tsx scripts/chatbot-decision-test.ts` if you touch message routing.
- `package.json` has `"build": "prisma generate && next build --webpack"`.
  That `--webpack` override has caused two production build failures;
  Turbopack is the Next 16 default and handles both cases. Removing it is a
  pending recommendation, not your call — but do not be surprised by it.

---

## 9. Known gaps and open questions

Raise these with the user rather than inventing answers:

1. **Who gets access?** The Realtime RLS policy and `ADMIN_EMAILS` both
   assume one person. If the distributor-facing approver needs the app, both
   change (§3.1).
2. **Is a Firebase project set up?** Ask; it lives in the owner's Google
   account and neither you nor the owner can skip it. **The owner must create
   it** — it needs a Google sign-in, accepting Firebase's terms, and
   downloading credential files, none of which an assistant should do on
   someone's account. See §4.1a for exactly what to ask them for.
3. **Play Store or direct APK?** Internal testing track gives automatic
   updates and no "unknown sources" friction; a sideloaded APK means manual
   updates forever. Recommend the internal track.
4. **Message templates** — none are approved yet, so out-of-window replies
   are currently impossible, not merely awkward (§4.4).
5. **Instagram and Messenger** are coded but not connected; build the UI
   channel-agnostically and they appear when the webhooks are wired.
6. **Delivery ticks** need backend work before the UI can show them (§4.3).
7. **The inbox endpoint is unpaginated** and caps at 200.

---

## 10. Domain glossary

- **Channel** — `whatsapp` | `website` | `messenger` | `instagram`; email
  arrives through a separate Hostinger webhook.
- **Handed off** — the bot has stopped replying on this conversation and a
  human must. The most consequential state in the system.
- **Brief** — the six-answer build questionnaire stored on the conversation.
- **Sourcing** — asking the distributor to price parts not in the catalogue,
  then getting the owner's approval before quoting the customer. Two internal
  numbers are involved, both defined in `lib/chatbot/internal-contacts.ts`.
- **High value** — a build enquiry at or above ₹2 lakh. The bot does not
  quote these; it captures a contact and promises a call-back
  (`lib/chatbot/high-value.ts`).
- **Sentinels** — `NEEDS_MENU` and `NEEDS_HUMAN`, emitted by the model to ask
  for the guided menu or a person. They must never reach a customer.
- **Guided menu** — the tappable drill-down (product → CPU → brand → socket →
  product card) shown when the model has nothing to answer.

---

*Written December 2026, from the session that built the backend. If something
here contradicts the code, the code is right and this document is stale — fix
it as you go.*
