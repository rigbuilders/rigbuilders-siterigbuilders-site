# Rig Builders Console — Windows app handoff

**For: a fresh Claude session that will build the Windows desktop app.**
**From: the session that built the Android app (RB Console) against the same backend.**

You are building a Windows desktop version of the Rig Builders Console: the
tool the owner uses to answer customers who message Rig Builders on WhatsApp,
the website chat widget, Facebook Messenger and Instagram. The Android app
already exists and works. The server side (a Next.js site on Vercel plus
Supabase) already exists and is in production. Your job is the Windows app,
matching the Android app's behaviour, with Windows-native strengths (tray,
startup, keyboard, big screen).

Read this whole document before writing code. Most of it is decisions already
made and mistakes already paid for.

---

## 0. Do this first

1. Ask for access to two folders on the owner's PC:
   - `C:\Users\ginni\rigbuilders-site`: the backend (Next.js 16, Supabase).
   - `C:\Users\ginni\AndroidStudioProjects\RigBuildersConsole`: the Android
     app. It is the **reference implementation**. When this document and that
     code disagree, the code is right.
2. In `rigbuilders-site`, read:
   - `docs/CHATBOT_ARCHITECTURE.md` (all of it: message flow and the
     incident catalogue in §6)
   - `docs/ANDROID_APP_HANDOFF.md` if present (the original brief for the
     Android app)
   - `lib/adminAuth.ts`, `lib/chatbot/types.ts`
   - `app/api/admin/chatbot/conversations/route.ts`
   - `app/api/admin/chatbot/conversations/[id]/route.ts`
   - `app/api/admin/chatbot/conversations/[id]/reply/route.ts`
   - `app/api/admin/chatbot/outbound/route.ts`, `lib/chatbot/whatsapp-outbound.ts`
   - `lib/chatbot/reply-window.ts`
   - `security/chatbot_reply_dedupe.sql`, `security/chatbot_attention_cleared.sql`,
     `security/chatbot_watchlist_and_realtime.sql`
3. In the Android project, skim `app/src/main/java/com/rigbuilders/console/`
   (file map in §9). Copy behaviour, not Kotlin.
4. Confirm the stack with the owner before scaffolding (§2).
5. Get the Supabase project URL and **anon** key. They are the
   `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` values in
   `rigbuilders-site/.env.local`. Ask the owner whether you may copy just those
   two lines (grep for them; never open or print the rest of that file, which
   holds the service role key), or let them paste the values in themselves.
6. Confirm with the owner that the latest backend is deployed. Some endpoints
   below were added recently. A 404 from one of them means "not deployed yet",
   not a bug.

Then, before any UI: get **one authenticated request** to
`GET https://www.rigbuilders.in/api/admin/chatbot/conversations` returning
real data from inside the app. That proves auth, networking and the data
contract at once.

---

## 1. Why this exists, and the measure of success

The business was losing customers: WhatsApp enquiries arrived when nobody was
looking, and by the time someone saw them the customer had bought elsewhere.

**Success is not features. It is: when a customer messages, the owner finds
out at once, and can see what that customer has already been told and reply
in seconds.** Build every decision against that. An ugly app that never misses
a message beats a beautiful one that misses one in twenty.

Telegram alerts and the web dashboard (`/admin/chatbot`) still exist and stay
as fallbacks. Do not remove or change them.

---

## 2. Stack (confirm with the owner)

The owner's usual desktop stack is **Tauri + Rust + React/TypeScript**.
Recommend **Tauri 2** unless they say otherwise:

- `@supabase/supabase-js` in the webview for auth and Realtime.
- **All calls to `rigbuilders.in` go through Tauri's HTTP plugin
  (`@tauri-apps/plugin-http`, Rust-side), not the webview's `fetch`.** The
  admin API sets no CORS headers, so a webview fetch from `tauri://localhost`
  is blocked. Supabase itself (auth, Realtime websocket) works fine from the
  webview.
- Plugins worth using: `tray-icon` (core), `plugin-notification` (Windows
  toasts), `plugin-autostart` (launch at login), `plugin-single-instance`,
  `plugin-deep-link` (§7), `plugin-store` or the OS keychain for the session
  (§8).

---

## 3. Authentication

`requireAdmin()` in `lib/adminAuth.ts` validates a **Supabase Auth access
token** sent as `Authorization: Bearer <token>`, then checks the email against
`ADMIN_EMAILS`.

- One Supabase sign-in (`signInWithPassword`) authenticates both the Supabase
  client (Realtime, where RLS checks `auth.jwt() ->> 'email'`) and every REST
  call. No API key, no second auth system.
- The only admin is **rigbuilders123@gmail.com**, both in `ADMIN_EMAILS` and
  hardcoded in the Realtime RLS policy. Prefill it on the login screen.
  Another user would need both changed. Ask before assuming.
- Tokens last an hour. **A 401 must refresh the session and retry once. Never
  sign the owner out because a refresh failed for lack of network.** Only a
  revoked refresh token should send them back to the login screen. A signed-out
  console is a missed customer.
- 403 means signed in, but not in `ADMIN_EMAILS`. Say exactly that.

---

## 4. Data model

### Channels
| Card label | `channel` value in DB/API | Website URL segment |
|---|---|---|
| Website | `website` | `website` |
| WhatsApp | `whatsapp` | `whatsapp` |
| Facebook | `messenger` | `facebook` |
| Instagram | `instagram` | `instagram` |

Email conversations also exist (`email`), but the reply route can't send to
them. The owner chose four cards; email has none.

### Conversation status
- `active`: the bot answers automatically.
- `handed_off`: **the bot is silent.** Set when the customer asks for a person,
  when the model escalates, when a human replies from the admin API, and when
  a template is sent.
- `closed`: archived. **The server never reopens a closed conversation.** If
  the customer writes again, a brand-new conversation is created and the bot
  answers without the old history. So "Close" always needs a confirmation that
  says this.

### "Needs a person" vs "resolved, bot kept off"
Column `attention_cleared_at` (migration `chatbot_attention_cleared.sql`):

- needsPerson = `status == handed_off` AND (`attention_cleared_at` is null OR the
  customer's latest message is newer than it). If either timestamp can't be
  parsed, treat it as needing a person.
- resolved = `handed_off` and not needsPerson. The bot is silent and nobody
  needs to act, until the customer writes again, when it automatically counts
  as needing a person again. That's deliberate: with the bot off, an unflagged
  message is a customer nobody answers.

### Messages
`chatbot_messages`: `id, conversation_id, role (user|assistant|system),
content, provider, created_at, media_url, media_type (image|document)`.

Render assistant messages by `provider`:
- `human`: "You"
- `human-template`: "You · template"
- `menu`, `build-brief`, `high-value`, `handoff`, `vision-ack`, `category:*`:
  scripted
- `<label>:partial`: a bot reply cut off mid-stream
- anything else: the model name ("Bot · gpt-oss-120b")
- `system` role: centred small text

Media is in the **public** bucket `chatbot-media`. Plain HTTPS URLs, no auth.
A URL can 404 if the object was removed: show a placeholder, not an error.

---

## 5. API (all under `https://www.rigbuilders.in`, all bearer-authenticated)

| Method + path | Notes |
|---|---|
| `GET /api/admin/chatbot/conversations?channel=X` | Newest first, max 200, unpaginated. Fields: `id, channel, status, updatedAt, createdAt, externalUserId, displayName, lastMessage{content,role,createdAt}, attentionClearedAt, lastInboundAt`. **Load the four channels as four requests:** one combined request lets a busy channel push a quiet one past the 200 cap. |
| `GET /api/admin/chatbot/conversations/:id` | `{ conversation, messages (oldest first, snake_case rows), sendWindow{open,lastInboundAt,label} }`. `conversation` is snake_case with `chatbot_users{display_name, channel_identities}`. The customer's id is `channel_identities[channel]`. |
| `PATCH /api/admin/chatbot/conversations/:id` | `{ status, resolved? }`. `resolved: true` only with `handed_off` ("done, keep bot off"). Any other change clears the resolved mark. |
| `POST /api/admin/chatbot/conversations/:id/reply` | `{ text, clientId }`. Also sets `handed_off`. Details below. |
| `GET /api/admin/chatbot/outbound` | `{ templates:[{name,language,category,body,variableCount}], canList }`. `body` still contains `{{1}}`… `canList=false` means `WA_BUSINESS_ACCOUNT_ID` isn't set, so fall back to a typed template name. |
| `POST /api/admin/chatbot/outbound` | `{ phone, templateName, language, variables[], renderedBody }` → `{ status, conversationId, phone }`. 400 = bad input, 502 = Meta refused it, and `error` is Meta's own text: **show it verbatim.** |
| `POST /api/admin/chatbot/conversations/:id/send-media` | multipart `file`, optional `caption`, max 16 MB. Check the size client-side. |
| watched/excluded numbers, questions, insights | Admin extras. See the handoff doc and the routes. |

Errors are `{ error, code? }`.

### Replying: duplicate protection
- Generate a `clientId` (a UUID) per reply, and **reuse the same id on every
  retry of that reply.** The server claims it before sending (table
  `chatbot_reply_dedupe`). A retry after an ambiguous timeout gets
  `{status:"ok", duplicate:true}` instead of messaging the customer twice.
- `409 code:"in_flight"`: an earlier attempt never confirmed and may or may not
  have arrived. Tell the user to check, and let them "Send again" with a **new**
  id.
- `422 code:"outside_24h_window"`: see below. Not retryable.
- 200 with `warning`: delivered but not saved to the thread. That's success;
  never resend it.
- Show a reply as "Sending…" until the server confirms. A failed reply shows
  the reason with Retry and Discard. Nothing fails silently. Sends must survive
  the user navigating away from the thread.

### The 24-hour window: the biggest trap
WhatsApp, Messenger and Instagram won't deliver free-form text more than 24h
after the customer's last message, or to someone who never wrote. After that
only an approved **Message Template** gets through: billed per send, fixed
wording, `{{n}}` blanks only. That's Meta policy and nothing gets round it.

- Every thread uses `sendWindow`. When it's closed, **remove the reply box**
  and show `label` plus a **"Send a template"** button (WhatsApp only), with
  the customer's number pre-filled and locked. A user must never be able to
  type a paragraph that can't be delivered.
- Also count the window down on the client (newest `role:user` message + 24h)
  so it closes while the screen is open. Ignore a stale server `closed` once a
  newer customer message has arrived live.
- Warn in the last 4 hours ("Reply window closes in 2h 10m").
- A template reopens the conversation once the customer replies; it isn't a
  separate permanent mode. Word the UI that way.

### New chat (template send)
- Phone field accepts "98765 43210", "+91 98765 43210", "098765-43210". The
  server normalises; show the client-side result ("Sends to +91 98765 43210").
  The rules are in `normalisePhone()` in `whatsapp-outbound.ts`.
- Template list from the GET. Never hardcode template names (currently
  `marketing_messages` with `{{1}}` = first name; `quote_ready` with name and
  total is being added).
- One field per blank, and a **live preview of the filled message** styled as
  an outgoing WhatsApp bubble. Send stays disabled until every blank is filled.
- A confirmation dialog showing number, template and the exact text, saying
  it's billed and can't be unsent.
- **Never auto-retry a template send.** On a timeout, say it may or may not have
  gone and to check the inbox first; otherwise the owner pays twice.
- On success, open the returned `conversationId` straight away.

### Things that are impossible (don't build fake versions)
- **Unsending or deleting a message on the customer's phone.** The Cloud API has
  no revoke endpoint, for bot or human messages alike. The owner asked; the
  answer was no. Hiding a message from the inbox only was offered but not
  built. Don't add it without asking: the inbox's job is to show what the
  customer was told.
- Messaging email conversations from the console.

---

## 6. Realtime

`chatbot_conversations` and `chatbot_messages` are in the `supabase_realtime`
publication with an RLS SELECT policy for the admin email.

- Thread: INSERT on `chatbot_messages` filtered by `conversation_id=eq.<id>`,
  and UPDATE on `chatbot_conversations` filtered by `id=eq.<id>` (read `status`
  and `attention_cleared_at` from the record).
- Inbox: INSERT on messages and any change on conversations, then a
  **debounced (≈400 ms) reload** of the lists. One customer message fires
  several events; reusing the list endpoint beats re-deriving order and last
  message from raw rows.
- **On every (re)subscribe, reload once.** Realtime only delivers to an open
  socket and never replays what you missed.
- Merge by message id (union, sorted by time). Messages are never deleted.
- A refresh requested while one is running must not be dropped: queue one more.
- Unique channel name per subscription (append a timestamp), and remove
  channels when a thread closes, or they pile up.

On Windows the app can stay in the tray, so the socket can stay open far
longer than on Android. That's the main desktop advantage. Still plan for
sleep, network drops and resume: reconnect, then reload.

---

## 7. Notifications, tray and links (Windows-specific)

- **Close to tray, don't quit.** Start at login (autostart, opt-out in
  settings). Single instance: a second launch focuses the existing window.
- While running, a new customer message (Realtime INSERT, `role:user`) raises
  a **Windows toast** with channel and sender. Clicking it opens that thread.
  Consider a quick-reply action on the toast if the plugin supports it.
- **Lock-screen privacy:** by default the toast shows channel and sender, not
  the message text. Make showing the text a setting.
- Tray icon badge or tooltip with the "Needs a person" count.
- Add a visible "last message received at …" / "live" indicator, so a dead
  socket is noticeable without a customer complaint.
- Telegram alerts link to
  `https://www.rigbuilders.in/admin/chatbot/<route>?c=<conversationId>`.
  Windows can't reliably hand https links to a desktop app, so on the PC those
  open the web dashboard, which reads `?c=` and opens that conversation. That's
  fine. If you want the app to open instead, register a custom scheme
  (`rbconsole://chat/<channel>/<id>`) with the deep-link plugin. That needs a
  server change to the Telegram links (`conversationUrl()` in
  `lib/chatbot/telegram.ts`): agree it with the owner first, and keep the https
  link as well.

---

## 8. Security rules (non-negotiable)

1. **The Supabase service role key never goes in the app, the repo or any build
   config.** It bypasses every RLS policy. Anon key plus the user's token only.
   If something seems to need the service key, the answer is a server endpoint.
2. No `META_VERIFY_TOKEN`, WhatsApp token, LLM key or Telegram token in the
   app. All sends go through the server.
3. Store the session encrypted: Windows Credential Manager via the OS keychain
   (e.g. the `keyring` crate behind a Tauri command), not plain localStorage.
4. Threads contain real names, numbers and addresses. No analytics or crash
   reporter that captures screens or message bodies. No feature that writes
   transcripts anywhere synced (OneDrive, Desktop). `chat-exports/` in the repo
   is gitignored for exactly this reason.
5. Supabase URL and anon key come from a gitignored config, not source.

---

## 9. UI the owner already approved (match it)

From the Android app, which the owner reviewed and refined:

- **Home: four channel cards** (Website, WhatsApp, Facebook, Instagram). Each
  leads with "N waiting on a person" (card turns red), then "N unread", then
  the latest customer, their message and how long ago. On a wide window this
  can become a left sidebar of the four channels instead.
- **Channel inbox, styled like WhatsApp's chat list:** large title, rounded
  search pill (searches name, number with or without +91, last message),
  filter chips **All / Unread / Needs a person**, with counts. No Favourites or
  Groups; the owner removed them. Rows: initials avatar (person icon for
  number-only contacts), bold name plus coloured time plus a dot when unread,
  "✓" before messages we sent, a red "Needs a person" tag, a grey "Bot off" tag
  for resolved chats. The WhatsApp inbox has a green **+** for New chat.
- **Unread is tracked locally** per conversation (newest message seen), with a
  baseline timestamp set on first run so history doesn't all show as unread. The
  server has no read state.
- **Status actions** in the thread's status strip and on a right-click menu
  (long-press on Android):
  - needs a person: **Done, hand back to bot** (→ active), **Done, keep bot off**
    (→ handed_off + resolved), **Close** (with confirmation)
  - resolved: **Turn bot back on**, **Needs a person again**
  - active: **Needs a person (pause bot)**, **Close**
  - The thread header also has Pause bot / Resume bot. If a status change fails,
    restore the server's real status and say why.
- **Thread:** customer messages on the left, ours on the right, labelled by
  provider (§4). Selectable text. Time inside each bubble. Media opens
  externally or inline. A "live" indicator. Opening a thread marks it read.
- **Logo:** `rigbuilders-site/public/icons/icon_only.svg` is a white mark;
  always place it on **black** (app icon, tray, login screen). Generate the
  `.ico` from it.
- Use the owner's own words for labels, as above: "Needs a person", "Bot off",
  "Done, hand back to bot", "Done, keep bot off".

Android file map, for reference:
- `data/AdminApi.kt`: every endpoint, 401 refresh-and-retry, error parsing
- `data/ReplySender.kt`: app-wide reply queue, `clientId` reuse rules, error mapping
- `data/ReplyWindow.kt`, `data/Outbound.kt`: window maths, phone normalising, `{{n}}` rendering
- `data/Models.kt`: JSON shapes and the `needsPerson` rule
- `data/ReadTracker.kt`: local unread tracking with a baseline
- `data/Channels.kt`: channel ↔ URL route mapping, deep-link parsing
- `ui/InboxViewModel.kt`: four-channel loading, debounced Realtime reload
- `ui/ThreadController.kt`: thread Realtime, merge, status changes
- `ui/ThreadScreen.kt`, `ui/InboxScreen.kt`, `ui/HomeScreen.kt`, `ui/NewChatScreen.kt`: the screens

---

## 10. Working with the owner

- They review backend changes. If you must change the server, match its house
  style:
  - comments explain **why** and name the incident behind the code
  - non-essential work (alerts, logging) is wrapped so it can never block a
    customer reply
  - migrations are idempotent and live in `security/`
  - run `npx tsc --noEmit` before claiming anything works
  - `npx tsx scripts/chatbot-decision-test.ts` if you touch message routing
- A migration that an endpoint depends on must be run **before** that endpoint
  deploys. Say so every time.
- Don't commit or push for them unless asked. Tell them which files changed.
  Point out uncommitted changes in their repo that you didn't make.
- They prefer targeted find-and-replace patches to full-file rewrites when their
  copy may have changed. Check a file hasn't changed before overwriting it.
- Ship in phases, each one installable and actually used:
  1. sign-in plus the four-channel home
  2. inbox, thread, reply, status actions, Realtime
  3. tray, toasts, autostart
  4. New chat plus the closed-window template flow
  5. media
  6. admin extras (watched/excluded numbers, questionnaire, insights)
- Test with real traffic, including after the PC has slept overnight. A
  notification path that works for ten minutes and fails the next morning is
  the failure this whole project exists to fix.
