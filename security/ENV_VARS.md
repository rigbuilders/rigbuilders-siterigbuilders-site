# Environment variables — required by the code

This is the authoritative list, extracted from every `process.env.*` reference in
the repo (plus `prisma/schema.prisma`). Compare it against your Vercel list.

## 🔒 Server-only secrets — must exist, mark **Sensitive**, rotate the leaked ones
| Variable | Used by | Notes |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | payment routes, adminAuth, sync-prices, supabaseAdmin | Full DB access — most sensitive key you have |
| `RAZORPAY_KEY_SECRET` | payment create/verify (signature) | Live payment secret |
| `RAZORPAY_KEY_ID` | payment/create | Server key id (falls back to the public one) |
| `RESEND_API_KEY` | order email, forgot-password | |
| `GOOGLE_PLACES_API_KEY` | /api/reviews | Restrict by IP/referrer in Google Cloud |
| `SYNC_SECRET_KEY` | /api/admin/sync-prices | Guards bulk price updates — use a long random value |
| `POSTGRES_PRISMA_URL` | Prisma (blog) — `schema.prisma` | ⚠️ see note below |
| `POSTGRES_URL_NON_POOLING` | Prisma migrations — `schema.prisma` | ⚠️ see note below |

## 🌐 Public (`NEXT_PUBLIC_*`) — safe to expose, shipped in the browser bundle
| Variable | Used by |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | supabase client + all admin clients |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | supabase client, BlogInteractions |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | checkout, CheckoutButton, payment/verify |
| `NEXT_PUBLIC_GOOGLE_PLACE_ID` | /api/reviews |
| `NEXT_PUBLIC_SITE_URL` | forgot-password reset link — **currently missing → falls back to `http://localhost:3000`** |

## ⚙️ Optional
| Variable | Used by | Default if unset |
|---|---|---|
| `ADMIN_EMAILS` | lib/adminAuth | `rigbuilders123@gmail.com` |

## 🤖 Chatbot (WhatsApp / Instagram / Messenger auto-replies)
Server-only, used by `lib/chatbot/*` and `app/api/webhook/[channel]/route.ts`. Each is
independently optional — a missing one just disables that provider/channel, never crashes
the route. You need at least one LLM provider for replies to work at all, and
`META_VERIFY_TOKEN` + a channel's own token for that channel's webhook to work.

Provider order is `LLM_*` (primary) then Gemini (fallback), with local Ollama taking
precedence over both when `OLLAMA_BASE_URL` is set. The `LLM_*` provider speaks the
standard OpenAI chat-completions protocol, so Together, DeepInfra, Fireworks, Groq,
OpenRouter, aicredits.in and OpenAI itself are all just a different `LLM_BASE_URL` —
switching vendor or model needs no code change.
| Variable | Used by | Default if unset |
|---|---|---|
| `GEMINI_API_KEY` | llm/providers/gemini | disables Gemini |
| `GEMINI_MODEL` | llm/providers/gemini | `gemini-2.5-flash-lite` |
| `LLM_API_KEY` | llm/providers/openai-compatible | falls back to `TOGETHER_API_KEY`; disables the primary provider if both unset |
| `LLM_BASE_URL` | llm/providers/openai-compatible | `https://api.together.xyz/v1` — accepts either the API base or a full `/chat/completions` URL |
| `LLM_MODEL` | llm/providers/openai-compatible | `openai/gpt-oss-120b` |
| `LLM_LABEL` | llm/providers/openai-compatible | model name after the `/` — stored in `chatbot_messages.provider`, shown in the admin inbox |
| `LLM_MAX_TOKENS` | llm/providers/openai-compatible | `700` (kept well under WhatsApp's 4096-char body cap) |
| `LLM_REASONING_EFFORT` | llm/providers/openai-compatible | unset — the parameter is omitted entirely. Only set it (e.g. `low`) once you've confirmed your gateway accepts `reasoning_effort`; some return a hard 400 for unknown parameters |
| `LLM_VISION_MODEL` | vision | `google/gemma-3-12b-it`. Describes inbound customer images; reuses `LLM_BASE_URL` and `LLM_API_KEY`, so it's a model name on the same endpoint, not a second integration |
| `META_VERIFY_TOKEN` | webhook GET handshake, all 3 adapters | disables all 3 channels |
| `WA_PHONE_ID` | adapters/whatsapp | disables WhatsApp |
| `WHATSAPP_ACCESS_TOKEN` | adapters/whatsapp | disables WhatsApp |
| `INSTAGRAM_ACCESS_TOKEN` | adapters/instagram | disables Instagram |
| `INSTAGRAM_BUSINESS_ID` | adapters/instagram | falls back to `/me/messages` endpoint |
| `MESSENGER_ACCESS_TOKEN` | adapters/messenger | disables Messenger |
| `META_GRAPH_API_VERSION` | adapters/meta-graph-client | `v21.0` |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | push-notify + PushNotificationSetup | disables push (public by design — must be a Config var, not a Secret, since the browser needs it) |
| `VAPID_PRIVATE_KEY` | push-notify | disables push (server-only secret) |
| `VAPID_SUBJECT` | push-notify | `mailto:rigbuilders123@gmail.com` |
| `PUSH_CHANNELS` | push-notify | unset = push for every channel. Comma-separated list to narrow, e.g. `website` — the other channels have their own apps that already notify |
| `TELEGRAM_BOT_TOKEN` | telegram + webhook/telegram | disables Telegram alerts (from @BotFather) |
| `TELEGRAM_CHAT_ID` | telegram | disables Telegram alerts — your private chat id, or a group id (negative number) once more than one person answers |
| `TELEGRAM_WEBHOOK_SECRET` | webhook/telegram | unset = no header check. **Set it.** Without it the reply endpoint is an open relay to your customers |
| `ADMIN_EMAIL_ALERTS` | admin-alerts | `on`. Set to `off` once Telegram is covering every message and the handoff emails are just noise |
| `QUOTE_ALERT_PHONES` | quote-routing | `917986553947,917814389247`. Comma-separated. Receives BOTH alert types — unmatched parts and completed build briefs. Only used when `QUOTE_ALERT_TEMPLATE` is also set — see below |
| `EMAIL_WEBHOOK_SECRET` | webhook/email | unset = endpoint returns 403 to everything. The secret shown once when creating the Hostinger Agentic Mail webhook — Hostinger sends it as `Authorization: Bearer <secret>`. **Set it**: this endpoint can send mail to customers |
| `EMAIL_WEBHOOK_DEBUG` | webhook/email | `false`. `true` logs incoming headers and body and processes nothing — for inspecting a payload shape. Accepts unauthenticated requests by design, so turn it off again |
| `DISTRIBUTOR_PHONES` | internal-contacts | `917986553947`. Comma-separated. **Messages from these numbers never reach the customer pipeline** — they're parsed as distributor quotes instead |
| `APPROVER_PHONES` | internal-contacts | `917814389247`. Comma-separated. Also excluded from the customer pipeline; their "send" / "updated quotation" decides a sourcing request |
| `QUOTE_ALERT_TEMPLATE` | quote-routing | unset = alerts go to Telegram only. WhatsApp cannot message an arbitrary number without an **approved Message Template**; set this to one with a single body parameter to turn the WhatsApp send on as well |
| `QUOTE_ALERT_TEMPLATE_LANG` | quote-routing | `en` |
| `OLLAMA_BASE_URL` | llm/providers/ollama | **TEMPORARY** — unset means "use Together"; set to `http://localhost:11434` for local Ollama testing only, delete when done |
| `OLLAMA_MODEL` | llm/providers/ollama | `llama3:latest ` (only read if `OLLAMA_BASE_URL` is set) |

This feature reuses `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_URL` above (via
`lib/supabaseAdmin.ts`) — no separate Supabase credentials needed. It writes to three new
tables (`chatbot_users`, `chatbot_conversations`, `chatbot_messages`) in the same project.

---

## 🛡️ Bot protection (rate limiting + Turnstile)
All optional and **fail-open**: with none of these set, the site behaves exactly as before —
rate limiting is skipped and Turnstile verification is skipped. Add them to turn each layer on.

| Variable | Used by | Default if unset |
|---|---|---|
| `UPSTASH_REDIS_REST_URL` | `lib/security/ratelimit.ts` (chatbot, forgot-password, payment/create, reviews) | rate limiting disabled (all requests allowed) |
| `UPSTASH_REDIS_REST_TOKEN` | same | rate limiting disabled |
| `TURNSTILE_SECRET_KEY` | `lib/security/turnstile.ts` (server verify on /api/auth/forgot-password) | Turnstile verification skipped |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | `components/Turnstile.tsx` (widget on signup/signin/forgot-password) | widget renders nothing; forms submit without a challenge |

### Setup — three dashboards, ~10 minutes
1. **Upstash (rate limiting).** Create a free Redis database at upstash.com → copy its **REST URL** and **REST token** into `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`. That alone activates the per-IP/visitor limits on the chatbot, password-reset, checkout and reviews endpoints.
2. **Cloudflare Turnstile (CAPTCHA).** dash.cloudflare.com → Turnstile → add a site (widget mode "Managed", invisible is fine) → copy the **Site key** into `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and the **Secret key** into `TURNSTILE_SECRET_KEY`. The widget then appears on signup/signin/forgot-password.
3. **Supabase (enforce the CAPTCHA on auth).** Supabase → Authentication → **Bot and Abuse Protection** → enable CAPTCHA, provider **Turnstile**, and paste the **same Turnstile secret key**. This is what makes signup/login server-side reject a request whose `captchaToken` is missing or invalid (the pages already send it). Without this step the Turnstile widget shows but Supabase won't enforce it.

### Edge layer (no code — do in the Vercel/Cloudflare dashboard)
- **Vercel Firewall** (Project → Firewall): enable **Attack Challenge Mode** during an attack, and add rate-limit rules on `/api/*` for always-on coverage that doesn't depend on Upstash.
- Or **proxy the domain through Cloudflare** for its bot management + a WAF in front of everything, independent of the app.

---

## ⚠️ Important mismatch to check
The Prisma schema reads **`POSTGRES_PRISMA_URL`** and **`POSTGRES_URL_NON_POOLING`**,
NOT `DATABASE_URL`. Your Vercel screenshot shows `DATABASE_URL`. If the two
`POSTGRES_*` names aren't also present, the **blog (Prisma) will fail in production**.
The Vercel/Neon integration usually creates all three — confirm the two `POSTGRES_*`
names exist, or update `schema.prisma` to use `DATABASE_URL`.

## Likely NOT yet in Vercel (verify — they weren't visible in the screenshot)
- `GOOGLE_PLACES_API_KEY` + `NEXT_PUBLIC_GOOGLE_PLACE_ID` (reviews break without them)
- `NEXT_PUBLIC_SITE_URL` (password-reset links point to localhost without it)
- `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING` (blog breaks without them)
- `ADMIN_EMAILS` (optional)

---

## How to confirm — fastest method (Vercel CLI)
```bash
npm i -g vercel
vercel login
vercel link          # link this folder to the project
vercel env ls        # lists every variable + which environments it's set in
```
To diff against what the code needs, pull them into a file and eyeball:
```bash
vercel env pull .env.vercel.check   # downloads current values for the linked env
```
Then make sure every name in the tables above appears. (Delete `.env.vercel.check`
after — it contains secrets and must not be committed.)

## How to confirm — in the dashboard
- Use the **search box** to look up each name from the tables above one by one.
- Check each is set for the right **Environments** (Production, Preview, and
  Development if you run `vercel dev`).
- The **"Needs Attention"** badge = Vercel noticed a secret stored in plaintext.
  For each: **rotate at the source**, paste the new value, tick **Sensitive**
  (so it can't be read back in the UI), and only tick *"I've revoked the old
  value"* AFTER you've actually revoked it at Razorpay/Supabase/etc.
