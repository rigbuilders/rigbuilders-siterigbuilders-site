import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

// POST /api/admin/sourcing/:id/lines/:lineId/resolve
// Resolves one parsed distributor line. `lineId` is the array index of the line
// in parsed_items. Actions (blueprint §4 / screen 2):
//   map    { productId }            -> link to an existing product AND learn an
//                                      alias (offered shorthand -> product), so
//                                      matching improves over time (§4.2)
//   draft  { nickname, category, cost } -> create a draft product (listing_created
//                                      "false", trigger derives price) and link it
//   manual { name, cost }           -> a one-off line, never written to products
//   cost   { cost }                 -> override the resolved cost for this line
// Never writes products.price or configurator_name (trigger-derived). Admin-gated.
export async function POST(req: Request, context: { params: Promise<{ id: string; lineId: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id, lineId } = await context.params;
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action || "");

  const { data: r, error } = await supabaseAdmin.from("sourcing_requests").select("parsed_items").eq("id", id).maybeSingle<{ parsed_items: any[] | null }>();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!r) return NextResponse.json({ error: "Sourcing request not found." }, { status: 404 });

  const items: any[] = Array.isArray(r.parsed_items) ? [...r.parsed_items] : [];
  const idx = Number(lineId);
  if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) {
    return NextResponse.json({ error: "Line not found." }, { status: 404 });
  }
  const line = items[idx];
  const offered = String(line?.offered || "").trim();

  try {
    if (action === "map") {
      const productId = String(body?.productId || "");
      if (!productId) return NextResponse.json({ error: "productId is required." }, { status: 400 });
      const { data: prod } = await supabaseAdmin.from("products").select("id, breadcrumb_name, name, category, distributor_price").eq("id", productId).maybeSingle();
      if (!prod) return NextResponse.json({ error: "Product not found." }, { status: 404 });
      // Learn the alias so this shorthand resolves itself next time.
      if (offered) {
        await supabaseAdmin.from("product_aliases").upsert(
          { alias: offered.toLowerCase(), product_id: productId, created_by: null },
          { onConflict: "alias" }
        );
      }
      line.resolution = {
        kind: "product",
        productId,
        name: prod.breadcrumb_name || prod.name,
        category: prod.category,
        cost: body?.cost != null ? Number(body.cost) : (line.price ?? Number(prod.distributor_price) ?? 0),
      };
    } else if (action === "draft") {
      const nickname = String(body?.nickname || offered || "").trim();
      const category = String(body?.category || "").trim() || null;
      const cost = Number(body?.cost ?? line.price);
      if (!nickname) return NextResponse.json({ error: "A name is required." }, { status: 400 });
      if (!Number.isFinite(cost) || cost <= 0) return NextResponse.json({ error: "A valid distributor price is required." }, { status: 400 });
      // Draft product — write only distributor_price; the trigger derives price.
      // Never set listing_created/status to published here (§4.2).
      const { data: created, error: insErr } = await supabaseAdmin
        .from("products")
        .insert({
          nickname, name: nickname, category, brand: "",
          distributor_price: cost, in_stock: true,
          listing_status: "draft", listing_created: "false",
          auto_generated: false, generated_notes: "added via sourcing — needs research",
        })
        .select("id, category")
        .single();
      if (insErr || !created) return NextResponse.json({ error: insErr?.message || "Draft create failed." }, { status: 500 });
      if (offered) {
        await supabaseAdmin.from("product_aliases").upsert({ alias: offered.toLowerCase(), product_id: created.id, created_by: null }, { onConflict: "alias" });
      }
      line.resolution = { kind: "product", productId: created.id, name: nickname, category: created.category, cost };
    } else if (action === "manual") {
      const name = String(body?.name || offered || "").trim();
      const cost = Number(body?.cost ?? line.price);
      if (!name) return NextResponse.json({ error: "A name is required." }, { status: 400 });
      line.resolution = { kind: "manual", name, category: body?.category || null, cost: Number.isFinite(cost) ? cost : null };
    } else if (action === "cost") {
      if (!line.resolution) return NextResponse.json({ error: "Resolve the line first, then edit its cost." }, { status: 400 });
      const cost = Number(body?.cost);
      if (!Number.isFinite(cost) || cost < 0) return NextResponse.json({ error: "A valid cost is required." }, { status: 400 });
      line.resolution.cost = cost;
    } else {
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  items[idx] = line;
  const { error: upErr } = await supabaseAdmin.from("sourcing_requests").update({ parsed_items: items, updated_at: new Date().toISOString() }).eq("id", id);
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  return NextResponse.json({ line: { lineId: String(idx), ...line } });
}
