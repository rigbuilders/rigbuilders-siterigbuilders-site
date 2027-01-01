import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";
import { getSlaSettings, workingMsUntil } from "@/lib/chatbot/sla";

export const dynamic = "force-dynamic";

// GET /api/admin/sourcing?status=awaiting_distributor
// Lists sourcing requests with a per-row SLA countdown (working-ms until due),
// overdue first. Returns a shape the app can render without recomputing — the
// server owns the SLA math (blueprint §4 / §5.4). Admin-gated.
export async function GET(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const status = new URL(req.url).searchParams.get("status");
  let query = supabaseAdmin
    .from("sourcing_requests")
    .select("id, customer_channel, customer_external_id, requested_parts, status, due_at, nudged_at, dispatched_at, created_at, updated_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const settings = await getSlaSettings();
  const rows = await Promise.all(
    (data ?? []).map(async (r) => {
      const slaMsRemaining = r.due_at ? await workingMsUntil(r.due_at, settings) : null;
      return {
        id: r.id,
        customerChannel: r.customer_channel,
        customerExternalId: r.customer_external_id,
        requestedParts: Array.isArray(r.requested_parts) ? r.requested_parts : [],
        status: r.status,
        dueAt: r.due_at,
        dispatchedAt: r.dispatched_at,
        nudgedAt: r.nudged_at,
        createdAt: r.created_at,
        slaMsRemaining,
        overdue: slaMsRemaining !== null && slaMsRemaining < 0,
      };
    })
  );

  // Overdue first (most overdue at the top), then soonest-due, then undated.
  rows.sort((a, b) => {
    const av = a.slaMsRemaining ?? Number.POSITIVE_INFINITY;
    const bv = b.slaMsRemaining ?? Number.POSITIVE_INFINITY;
    return av - bv;
  });

  return NextResponse.json({ requests: rows });
}
