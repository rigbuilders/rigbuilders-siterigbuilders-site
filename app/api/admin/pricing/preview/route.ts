import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// POST { items: [{ cost, category }] } → { prices: [{ cost, category, sellingPrice }] }
//
// The ONE pricing path for any screen that needs to show a selling price before
// a row exists. It calls the DB's compute_selling_price() via rpc — the same
// function the products trigger uses — so a previewed price can never disagree
// with the price the PDF ultimately prints (blueprint §2.3 / §5.1). Clients must
// not reimplement the 49/99 rounding; call this. Admin-gated, service role.
export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = await req.json().catch(() => ({}));
  const items = Array.isArray(body?.items) ? body.items : [];
  if (items.length === 0) return NextResponse.json({ prices: [] });
  if (items.length > 200) return NextResponse.json({ error: "Too many items." }, { status: 400 });

  const prices = await Promise.all(
    items.map(async (it: { cost?: unknown; category?: unknown }) => {
      const cost = Number(it?.cost) || 0;
      const category = typeof it?.category === "string" ? it.category : "";
      if (cost <= 0) return { cost, category, sellingPrice: 0 };
      // Param names MUST match the SQL function (p_cost, p_category) — PostgREST
      // matches rpc args by name, and a mismatch silently fails the call.
      const { data, error } = await admin.rpc("compute_selling_price", { p_cost: cost, p_category: category });
      if (error) {
        console.error(`[pricing:preview] rpc failed for ${category} @ ${cost}: ${error.message}`);
        return { cost, category, sellingPrice: null as number | null, error: true };
      }
      return { cost, category, sellingPrice: Number(data) };
    })
  );

  return NextResponse.json({ prices });
}
