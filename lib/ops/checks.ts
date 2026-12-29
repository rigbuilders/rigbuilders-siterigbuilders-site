import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { CheckResult } from "./types";

/**
 * The checks. Two kinds, and both are needed:
 *
 *  - STATE checks read the database ("is a customer waiting?").
 *  - PROBES actively exercise a path ("does the email pipeline answer?").
 *
 * At roughly two genuine enquiries a month, silence is a normal Tuesday, so
 * "no traffic" can never be read as "broken" — and equally cannot be read as
 * "fine". That is exactly how the email webhook failed every delivery for
 * three weeks unnoticed. Probes don't depend on a customer showing up.
 */

const HOUR = 3_600_000;
const BASE_URL = (process.env.OPS_BASE_URL || "https://www.rigbuilders.in").replace(/\/$/, "");
const PROBE_ADDRESS = "ops-probe@example.com";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

interface Msg { conversation_id: string; role: string; created_at: string }
interface Conv { id: string; channel: string; status: string }

/** Newest message per conversation, over a window long enough to catch stragglers. */
async function latestPerConversation(days: number): Promise<{ convs: Conv[]; last: Map<string, Msg> } | null> {
  const since = ago(days * 24 * HOUR);
  const [c, m] = await Promise.all([
    supabaseAdmin.from("chatbot_conversations").select("id, channel, status").gte("updated_at", since),
    supabaseAdmin
      .from("chatbot_messages")
      .select("conversation_id, role, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(5000),
  ]);
  if (c.error || m.error) return null;
  const last = new Map<string, Msg>();
  for (const msg of (m.data ?? []) as Msg[]) last.set(msg.conversation_id, msg);
  return { convs: (c.data ?? []) as Conv[], last };
}

function dbFailure(key: string, label: string, urgent: boolean): CheckResult {
  // A monitor that can't read its own data must say so, not report "healthy".
  return { key, label, ok: false, urgent, detail: "Could not read the database, so this check could not run." };
}

export async function runStateChecks(): Promise<CheckResult[]> {
  const out: CheckResult[] = [];

  // provider='none' is written ONLY on failure (LLM unconfigured, quotation PDF
  // failed). Zero-instrumentation "the bot is failing" signal.
  const none = await supabaseAdmin
    .from("chatbot_messages").select("id", { count: "exact", head: true })
    .eq("provider", "none").gte("created_at", ago(24 * HOUR));
  out.push(none.error ? dbFailure("bot_failures", "Bot failures", true) : {
    key: "bot_failures", label: "Bot failures (24h)", urgent: true,
    ok: (none.count ?? 0) === 0,
    detail: `${none.count ?? 0} bot repl${none.count === 1 ? "y" : "ies"} failed in the last 24h (provider = none). Customers got an apology instead of an answer.`,
  });

  // A website reply cut off mid-stream.
  const partial = await supabaseAdmin
    .from("chatbot_messages").select("id", { count: "exact", head: true })
    .like("provider", "%:partial").gte("created_at", ago(24 * HOUR));
  out.push(partial.error ? dbFailure("truncated_replies", "Truncated replies", false) : {
    key: "truncated_replies", label: "Truncated replies (24h)", urgent: false,
    ok: (partial.count ?? 0) === 0,
    detail: `${partial.count ?? 0} website repl${partial.count === 1 ? "y was" : "ies were"} cut off mid-stream in the last 24h.`,
  });

  const data = await latestPerConversation(14);
  if (!data) {
    for (const [k, l] of [["customer_waiting", "Customer waiting"], ["stuck_handoffs", "Stuck handoffs"], ["unanswered_email", "Unanswered email"]] as const)
      out.push(dbFailure(k, l, false));
  } else {
    const now = Date.now();
    const age = (m: Msg) => now - new Date(m.created_at).getTime();
    const waiting = (pred: (c: Conv) => boolean, minAge: number) =>
      data.convs.filter((c) => {
        const m = data.last.get(c.id);
        return m && m.role === "user" && age(m) > minAge && pred(c);
      });

    const w = waiting((c) => c.status !== "handed_off", 2 * HOUR);
    out.push({ key: "customer_waiting", label: "Customer waiting >2h", urgent: false, ok: w.length === 0,
      detail: `${w.length} conversation(s) where the customer spoke last and nobody replied for over 2h (${[...new Set(w.map((c) => c.channel))].join(", ")}).` });

    const h = waiting((c) => c.status === "handed_off", 12 * HOUR);
    out.push({ key: "stuck_handoffs", label: "Stuck handoffs >12h", urgent: false, ok: h.length === 0,
      detail: `${h.length} handed-off conversation(s) where the bot is silent and the customer has waited over 12h.` });

    const e = waiting((c) => c.channel === "email", 24 * HOUR);
    out.push({ key: "unanswered_email", label: "Unanswered email >24h", urgent: false, ok: e.length === 0,
      detail: `${e.length} email conversation(s) unanswered for over 24h.` });
  }

  const stalled = await supabaseAdmin
    .from("sourcing_requests").select("id", { count: "exact", head: true })
    .in("status", ["awaiting_distributor", "awaiting_approval"]).lt("updated_at", ago(48 * HOUR));
  out.push(stalled.error ? dbFailure("sourcing_stalled", "Sourcing stalled", false) : {
    key: "sourcing_stalled", label: "Sourcing stalled >48h", urgent: false, ok: (stalled.count ?? 0) === 0,
    detail: `${stalled.count ?? 0} sourcing request(s) waiting on the distributor or an approval for over 48h.`,
  });

  return out;
}

async function getJson(url: string, init?: RequestInit, timeoutMs = 20_000): Promise<{ status: number; body: any } | { error: string }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/**
 * Probes. Run at a slower cadence than state checks because the pipeline probe
 * goes through handleMessage(), which persists a conversation for the probe
 * address and posts the normal Telegram inbound alert. Frequent runs would
 * spam both.
 */
export async function runProbes(): Promise<CheckResult[]> {
  const out: CheckResult[] = [];

  // `debugMode` makes the webhook swallow every email silently.
  const cfg = await getJson(`${BASE_URL}/api/webhook/email`);
  if ("error" in cfg) {
    out.push({ key: "email_config", label: "Email webhook reachable", urgent: true, ok: false, detail: `Webhook did not respond: ${cfg.error}` });
  } else {
    const ok = cfg.status === 200 && cfg.body?.configured === true && cfg.body?.debugMode !== true;
    out.push({ key: "email_config", label: "Email webhook config", urgent: true, ok,
      detail: ok ? "ok" : cfg.body?.debugMode ? "EMAIL_WEBHOOK_DEBUG is on — every incoming email is being swallowed." : `Webhook reports configured=${cfg.body?.configured} (HTTP ${cfg.status}). Check EMAIL_WEBHOOK_SECRET and RESEND_API_KEY.` });
  }

  // End-to-end canary: whole pipeline incl. the model, nothing mailed.
  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret) {
    out.push({ key: "email_pipeline", label: "Email pipeline dry run", urgent: true, ok: false, detail: "EMAIL_WEBHOOK_SECRET is not set on the monitor, so the dry run could not authenticate." });
  } else {
    const r = await getJson(`${BASE_URL}/api/webhook/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify({
        dryRun: true,
        event: "message.received",
        data: { from: PROBE_ADDRESS, subject: "Ops probe", plainBody: "Hi, what is the price of a Ryzen 5 5600X?", messageId: `<ops-probe-${Date.now()}@probe>` },
      }),
    }, 55_000);
    const preview = "error" in r ? "" : String(r.body?.preview ?? "");
    const failureFallback = /having trouble getting you an answer|couldn't put a reply together|something went wrong on our end/i.test(preview);
    const ok = !("error" in r) && r.status === 200 && preview.length > 0 && !failureFallback;
    out.push({ key: "email_pipeline", label: "Email pipeline dry run", urgent: true, ok,
      detail: ok ? "ok" : "error" in r ? `Dry run failed: ${r.error}` : r.status !== 200 ? `Dry run returned HTTP ${r.status}.` : failureFallback ? "Dry run produced the failure apology instead of a real reply." : "Dry run returned no reply." });
  }

  const token = process.env.META_VERIFY_TOKEN;
  if (!token) {
    out.push({ key: "llm_health", label: "Chatbot health probes", urgent: true, ok: false, detail: "META_VERIFY_TOKEN is not set on the monitor, so llm-health could not be called." });
  } else {
    const t = encodeURIComponent(token);
    const stages = await getJson(`${BASE_URL}/api/admin/chatbot/llm-health?token=${t}&stages=1`, undefined, 60_000);
    const failed = "error" in stages || !Array.isArray(stages.body?.stages)
      ? null
      : (stages.body.stages as { stage: string; ok: boolean }[]).filter((s) => !s.ok).map((s) => s.stage);
    out.push({ key: "chatbot_stages", label: "Chatbot pipeline stages", urgent: true,
      ok: failed !== null && failed.length === 0,
      detail: failed === null ? `Could not run the stage walk (${"error" in stages ? stages.error : `HTTP ${stages.status}`}).` : `Failing stage(s): ${failed.join(", ")}.` });

    const wa = await getJson(`${BASE_URL}/api/admin/chatbot/llm-health?token=${t}&whatsapp=1`, undefined, 30_000);
    const w = "error" in wa ? null : wa.body?.whatsapp;
    out.push({ key: "whatsapp_token", label: "WhatsApp access token", urgent: true, ok: w?.tokenValid === true,
      detail: w?.tokenValid === true ? "ok" : w ? `WhatsApp token invalid or unreachable (${w.httpStatus ?? w.networkError ?? "missing env"}). Replies will fail.` : "Could not run the WhatsApp check." });
  }

  // Quotation PDF probe is deliberately not wired yet: it is known-broken and
  // being fixed in another session. Add it once that lands, using
  // generateQuotationPDF() with a one-item quote plus a storage upload.
  return out;
}
