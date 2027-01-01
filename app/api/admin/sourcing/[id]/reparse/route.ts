import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";
import { getRequest, updateRequest, parseDistributorReply, itemsMissingBrand } from "@/lib/chatbot/sourcing";

export const dynamic = "force-dynamic";

// POST /api/admin/sourcing/:id/reparse  body: { distributorReply? }
// Re-runs the LLM parse of the distributor's reply (after the human corrects the
// raw text, or just to retry). Saves the (possibly edited) raw reply + the parsed
// lines. Never guesses silently — returns how many lines it read and which are
// still missing a brand, for the review screen to surface (§5.5). Admin-gated.
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const request = await getRequest(id);
  if (!request) return NextResponse.json({ error: "Sourcing request not found." }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const editedReply = typeof body?.distributorReply === "string" ? body.distributorReply.trim() : undefined;

  // Prefer the just-edited raw text; else the stored verbatim reply.
  let reply = editedReply;
  if (reply === undefined) {
    const { data } = await supabaseAdmin.from("sourcing_requests").select("distributor_reply").eq("id", id).maybeSingle<{ distributor_reply: string | null }>();
    reply = data?.distributor_reply ?? "";
  }
  if (!reply) return NextResponse.json({ error: "No distributor reply to parse. Paste it first." }, { status: 400 });

  const parsed = await parseDistributorReply(request.requestedParts, reply);
  if (!parsed) {
    return NextResponse.json({ error: "Could not parse the reply — leave it for manual entry." }, { status: 422 });
  }

  await updateRequest(id, { distributorReply: reply, parsedItems: parsed });

  const missingBrand = itemsMissingBrand(parsed);
  return NextResponse.json({
    parsed,
    coverage: { requested: request.requestedParts.length, parsed: parsed.length },
    missingBrand: missingBrand.map((i) => i.offered),
  });
}
