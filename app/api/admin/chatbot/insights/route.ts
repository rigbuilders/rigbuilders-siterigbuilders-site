import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { findProblemConversations, gatherMetrics, generateRecommendations } from "@/lib/chatbot/insights";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/admin/chatbot/insights?days=30&recommend=1
 *
 * Metrics are always computed — they're database reads and cost nothing.
 * The written recommendations are opt-in via `recommend=1` because they cost
 * an LLM call over a sample of transcripts, and the numbers alone are often
 * enough to see what's wrong.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status ?? 401 });

  const daysParam = Number(req.nextUrl.searchParams.get("days"));
  // Capped at a year: the queries pull every message in the window, and an
  // unbounded range would eventually time the function out.
  const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(daysParam, 365) : 30;
  const wantRecommendations = req.nextUrl.searchParams.get("recommend") === "1";

  try {
    const metrics = await gatherMetrics(days);
    if (!metrics) return NextResponse.json({ error: "Could not read conversation data" }, { status: 500 });

    const problems = await findProblemConversations(days);

    const recommendations = wantRecommendations
      ? await generateRecommendations(metrics, problems)
      : null;

    return NextResponse.json({
      metrics,
      // Transcripts are deliberately not returned to the browser — they
      // contain customer messages and the page doesn't need them. Only the
      // reasons they were flagged, which is what's actionable.
      problems: problems.map((p) => ({
        conversationId: p.conversationId,
        channel: p.channel,
        reason: p.reason,
      })),
      recommendations,
    });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
