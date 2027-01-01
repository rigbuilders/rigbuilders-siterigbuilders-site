import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// POST /api/admin/quotations/:id/approve → pipeline_status = 'approved'.
// Approval is a review-screen decision (§5a); it does NOT deliver — only
// /send does. `status` is left as-is ('final' is written only on send, keeping
// its "sent" meaning). Admin-gated.
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const { data: q, error } = await admin.from("quotations").select("pipeline_status").eq("id", id).maybeSingle<{ pipeline_status: string }>();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!q) return NextResponse.json({ error: "Quotation not found." }, { status: 404 });
  if (q.pipeline_status === "sent") return NextResponse.json({ error: "Already sent — cannot re-approve." }, { status: 409 });

  const { error: upErr } = await admin
    .from("quotations")
    .update({ pipeline_status: "approved", updated_at: new Date().toISOString() })
    .eq("id", id);
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  return NextResponse.json({ ok: true, pipeline_status: "approved" });
}
