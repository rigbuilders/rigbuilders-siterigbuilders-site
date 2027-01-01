import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// POST /api/admin/quotations/:id/request-changes  body: { notes }
// Sends a quotation back with notes → pipeline_status 'changes_requested'. The
// notes are stored in data.changeNotes (no schema change) for the editor to show.
// From here the editor edits and re-approves (§3 state machine). Admin-gated.
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const body = await req.json().catch(() => ({}));
  const notes = String(body?.notes || "").trim();
  if (!notes) return NextResponse.json({ error: "Notes are required to request changes." }, { status: 400 });

  const { data: q, error } = await admin.from("quotations").select("data, pipeline_status").eq("id", id).maybeSingle<{ data: any; pipeline_status: string }>();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!q) return NextResponse.json({ error: "Quotation not found." }, { status: 404 });
  if (q.pipeline_status === "sent") return NextResponse.json({ error: "Already sent — cannot request changes." }, { status: 409 });

  const data = { ...(q.data || {}), changeNotes: notes, changeNotesAt: new Date().toISOString() };
  const { error: upErr } = await admin
    .from("quotations")
    .update({ pipeline_status: "changes_requested", data, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  return NextResponse.json({ ok: true, pipeline_status: "changes_requested" });
}
