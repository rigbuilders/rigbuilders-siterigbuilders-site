import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { runMonitor } from "@/lib/ops/monitor";
import { notifyTelegramOpsFailure } from "@/lib/chatbot/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * GET /api/cron/ops-monitor?tier=state|probes|all
 *
 * Called by an external pinger (GitHub Actions) because the Vercel account is
 * on Hobby, where cron is limited to once a day — too slow to notice a customer
 * waiting two hours. Gated by CRON_SECRET: this route reads customer data and
 * sends Telegram messages, so it must not be public HTTP.
 */
function authorised(header: string | null): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected || !header) return false;
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : header;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!authorised(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const t = req.nextUrl.searchParams.get("tier");
  const tier = t === "probes" || t === "all" ? t : "state";
  try {
    return NextResponse.json({ ok: true, ...(await runMonitor(tier)) });
  } catch (err) {
    // The monitor itself broke. Say so — a dead monitor looks exactly like a
    // healthy system, which is the failure this project exists to prevent.
    await notifyTelegramOpsFailure({
      what: "Ops monitor crashed",
      detail: (err as Error).message,
    }).catch(() => {});
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
