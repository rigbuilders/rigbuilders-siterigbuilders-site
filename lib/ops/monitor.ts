import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getTelegramConfig } from "@/lib/chatbot/config";
import { notifyTelegramOpsFailure } from "@/lib/chatbot/telegram";
import { runProbes, runStateChecks } from "./checks";
import type { CheckResult } from "./types";

/**
 * Runs checks and tells the owner ONLY when something changes: first failure,
 * and recovery. Silence means healthy. A routine "all good" message trains the
 * owner to ignore the channel, which is how three weeks of dead email went
 * unnoticed. Routine status belongs in the daily brief (Phase 2).
 *
 * Nothing here may throw into the caller's response path — an alerting bug must
 * not take anything else down.
 */

const QUIET_START_HOUR = 0; // 12am IST
const QUIET_END_HOUR = 5; // 5am IST

export function inQuietHours(now = new Date()): boolean {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(now)
  ) % 24;
  return hour >= QUIET_START_HOUR && hour < QUIET_END_HOUR;
}

async function sendPlain(text: string): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg) return;
  try {
    await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: cfg.chatId, text }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    console.error(`[ops:monitor] recovery send failed: ${(err as Error).message}`);
  }
}

interface StateRow { check_key: string; status: string; alerted_at: string | null; failing_since: string | null }

export interface MonitorSummary { ran: number; failing: string[]; newlyAlerted: string[]; recovered: string[]; quietHours: boolean }

export async function runMonitor(tier: "state" | "probes" | "all"): Promise<MonitorSummary> {
  const quiet = inQuietHours();
  const results: CheckResult[] = [];
  if (tier !== "probes") results.push(...(await runStateChecks()));
  if (tier !== "state") results.push(...(await runProbes()));

  // Non-urgent checks are skipped entirely in quiet hours: state is left as-is,
  // so a failure found at 3am is alerted at the first run after 5am.
  const active = results.filter((r) => r.urgent || !quiet);

  const { data } = await supabaseAdmin.from("ops_check_state").select("check_key, status, alerted_at, failing_since")
    .in("check_key", active.map((r) => r.key));
  const prev = new Map(((data ?? []) as StateRow[]).map((r) => [r.check_key, r]));

  const toAlert: CheckResult[] = [];
  const recovered: CheckResult[] = [];
  const nowIso = new Date().toISOString();

  for (const r of active) {
    const p = prev.get(r.key);
    const wasFailing = p?.status === "failing";
    if (!r.ok && (!wasFailing || !p?.alerted_at)) toAlert.push(r);
    if (r.ok && wasFailing && p?.alerted_at) recovered.push(r);

    await supabaseAdmin.from("ops_check_state").upsert({
      check_key: r.key,
      status: r.ok ? "ok" : "failing",
      failing_since: r.ok ? null : wasFailing ? p?.failing_since : nowIso,
      last_detail: r.detail.slice(0, 500),
      last_checked_at: nowIso,
      // Keep the original alert time while still failing; clear on recovery.
      alerted_at: r.ok ? null : wasFailing ? p?.alerted_at ?? null : null,
    });
  }

  if (toAlert.length > 0) {
    await notifyTelegramOpsFailure({
      what: `Monitor: ${toAlert.length} check${toAlert.length > 1 ? "s" : ""} failing`,
      detail: toAlert.map((r) => `• ${r.label}: ${r.detail}`).join("\n"),
    }).catch(() => {});
    await supabaseAdmin.from("ops_check_state").update({ alerted_at: nowIso }).in("check_key", toAlert.map((r) => r.key));
  }
  if (recovered.length > 0) {
    await sendPlain(`✅ Recovered: ${recovered.map((r) => r.label).join(", ")}`);
  }

  return {
    ran: active.length,
    failing: active.filter((r) => !r.ok).map((r) => r.key),
    newlyAlerted: toAlert.map((r) => r.key),
    recovered: recovered.map((r) => r.key),
    quietHours: quiet,
  };
}
