import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

const prettyCat = (s: string) => String(s || "other").replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// POST /api/admin/sourcing/:id/to-quotation
// Builds a DRAFT quotation from the request's resolved lines. Each line's selling
// price is computed server-side via rpc(compute_selling_price) — never a client
// replica — from its resolved distributor cost. Prices are snapshotted into
// data.cats (with productId per line). The quote starts at pipeline_status=draft
// for the editor/review screen; it does NOT send. GST defaults to inclusive
// (distributor costs) with location 'outside' (safe) pending the editor's
// pincode/override. Admin-gated.
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const { data: r, error } = await supabaseAdmin.from("sourcing_requests").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!r) return NextResponse.json({ error: "Sourcing request not found." }, { status: 404 });

  const parsed: any[] = Array.isArray(r.parsed_items) ? r.parsed_items : [];
  const resolved = parsed.filter((l) => l.resolution);
  const unresolved = parsed.filter((l) => !l.resolution).map((l) => l.offered);
  if (resolved.length === 0) {
    return NextResponse.json({ error: "No resolved lines yet — resolve the parsed lines first." }, { status: 400 });
  }

  // Price each line from its resolved cost via the SQL function (the one path).
  const byCat = new Map<string, { dbCat: string; label: string; parts: any[] }>();
  let total = 0;
  for (const l of resolved) {
    const res = l.resolution;
    const cost = Number(res.cost) || 0;
    const category = res.category || "other";
    let sp = 0;
    if (cost > 0) {
      const { data: spData, error: spErr } = await supabaseAdmin.rpc("compute_selling_price", { p_cost: cost, p_category: category });
      if (spErr) {
        console.error(`[sourcing:to-quotation] price rpc failed for ${category} @ ${cost}: ${spErr.message}`);
        sp = 0;
      } else {
        sp = Number(spData) || 0;
      }
    }
    total += sp;
    if (!byCat.has(category)) byCat.set(category, { dbCat: category, label: prettyCat(category), parts: [] });
    byCat.get(category)!.parts.push({
      name: res.name || l.offered,
      price: sp,
      cost,
      qty: 1,
      productId: res.kind === "product" ? res.productId : null,
      manual: res.kind === "manual",
    });
  }

  const cats = [...byCat.values()];
  const { data: q, error: insErr } = await supabaseAdmin
    .from("quotations")
    .insert({
      title: `Sourced quotation — ${r.customer_external_id ?? "customer"}`,
      customer_phone: r.customer_channel === "whatsapp" ? r.customer_external_id : null,
      quote_date: new Date().toISOString().slice(0, 10),
      status: "draft",
      pipeline_status: "draft",
      source: r.conversation_id ? "chatbot" : "admin",
      conversation_id: r.conversation_id ?? null,
      sourcing_request_id: id,
      gst_location: "outside",   // safe default; the editor derives from pincode + allows override (§5.3)
      gst_inclusive: true,        // distributor-cost-derived prices are GST-inclusive (§6.1)
      pricing_mode: "percent_only",
      delivery: 0,
      delivery_amount: 0,
      delivery_confirmed: false,  // a build quote cannot be sent until this is confirmed
      data: { cats, showGst: true, deliveryMode: "tbd" },
      total,
    })
    .select("id")
    .single();
  if (insErr || !q) return NextResponse.json({ error: insErr?.message || "Quotation create failed." }, { status: 500 });

  return NextResponse.json({ quotationId: q.id, lines: resolved.length, unresolved });
}
