import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin } from "@/lib/adminAuth";
import { findRelevantProducts } from "@/lib/chatbot/product-knowledge";

export const dynamic = "force-dynamic";

// GET /api/admin/sourcing/:id → the request, the distributor's RAW reply (kept
// verbatim), the parsed lines, and a per-line match state (alias hit, catalogue
// suggestion, or nothing). Plus coverage ("read N of M") so a silent partial
// parse is visible (§5.5). This is the payload the Reply-review screen renders;
// the server does the matching, the client only displays. Admin-gated.
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await context.params;
  const { data: r, error } = await supabaseAdmin.from("sourcing_requests").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!r) return NextResponse.json({ error: "Sourcing request not found." }, { status: 404 });

  const requested: string[] = Array.isArray(r.requested_parts) ? r.requested_parts : [];
  const parsed: any[] = Array.isArray(r.parsed_items) ? r.parsed_items : [];

  const lines = await Promise.all(
    parsed.map(async (item: any, index: number) => {
      // Already resolved by a human in a previous pass — keep that, don't re-suggest.
      if (item.resolution) {
        return { lineId: String(index), ...item, matchState: { kind: "resolved" } };
      }

      const offered = String(item.offered || "").trim();
      let matchState: any = { kind: "none" };

      if (offered) {
        // 1. A learned alias is the strongest signal — a human mapped this exact
        //    shorthand to a product before.
        const { data: alias } = await supabaseAdmin
          .from("product_aliases")
          .select("product_id")
          .eq("alias", offered.toLowerCase())
          .maybeSingle<{ product_id: string }>();

        if (alias) {
          const { data: prod } = await supabaseAdmin
            .from("products")
            .select("id, name, breadcrumb_name, category, distributor_price, in_stock")
            .eq("id", alias.product_id)
            .maybeSingle();
          if (prod) matchState = { kind: "alias", product: prod };
        }

        // 2. Fall back to a catalogue search — a SUGGESTION only, never auto-applied.
        if (matchState.kind === "none") {
          const candidates = await findRelevantProducts(offered, 3);
          if (candidates.length > 0) {
            matchState = {
              kind: "suggestion",
              candidates: candidates.map((c) => ({
                id: c.id,
                name: c.breadcrumb_name || c.name,
                category: c.category,
                price: c.price, // retail hint; the resolved distributor cost is read on 'map'
                in_stock: c.in_stock,
              })),
            };
          }
        }
      }

      return { lineId: String(index), ...item, matchState };
    })
  );

  return NextResponse.json({
    request: {
      id: r.id,
      conversationId: r.conversation_id,
      customerChannel: r.customer_channel,
      customerExternalId: r.customer_external_id,
      requestedParts: requested,
      brief: r.brief ?? null,
      status: r.status,
      dueAt: r.due_at,
      dispatchedAt: r.dispatched_at,
      nudgedAt: r.nudged_at,
      createdAt: r.created_at,
    },
    distributorReply: r.distributor_reply ?? null,
    lines,
    // Coverage: the distributor was asked for `requested.length` parts and the
    // parser read `lines.length`. Surfacing this is what makes a partial parse
    // visible instead of silently dangerous (§5.5).
    coverage: { requested: requested.length, parsed: lines.length },
  });
}
