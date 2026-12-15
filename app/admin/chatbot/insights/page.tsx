"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabaseClient";
import { FaArrowLeft, FaSync, FaLightbulb } from "react-icons/fa";
import type { InsightMetrics } from "@/lib/chatbot/insights";

/**
 * What the bot has actually been doing, and what to change about it.
 *
 * The numbers are the point. A written recommendation is an opinion; "38% of
 * product questions ended in a handoff" is a fact that points at a fix.
 */

interface Problem {
  conversationId: string;
  channel: string;
  reason: string;
}

interface InsightsResponse {
  metrics: InsightMetrics;
  problems: Problem[];
  recommendations: string | null;
}

async function authedFetch(path: string) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const res = await fetch(path, {
    headers: { Authorization: `Bearer ${session?.access_token}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json as InsightsResponse;
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

/** Rates where high is bad, so the eye goes to the right numbers. */
function rateTone(value: number, warnAbove: number): string {
  return value >= warnAbove ? "text-yellow-400" : "text-white";
}

export default function InsightsPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (windowDays: number, recommend = false) => {
    if (recommend) setThinking(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await authedFetch(
        `/api/admin/chatbot/insights?days=${windowDays}${recommend ? "&recommend=1" : ""}`
      );
      setData(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      setThinking(false);
    }
  }, []);

  useEffect(() => {
    load(days);
  }, [days, load]);

  const m = data?.metrics;

  return (
    <div className="min-h-screen bg-brand-black text-brand-text p-4 md:p-8">
      <div className="max-w-5xl mx-auto">
        <Link
          href="/admin/chatbot"
          className="flex items-center gap-2 text-xs uppercase font-bold text-white/70 hover:text-white mb-4"
        >
          <FaArrowLeft /> Back to chatbot
        </Link>

        <div className="flex items-end justify-between flex-wrap gap-4 mb-6">
          <div>
            <h1 className="font-orbitron text-2xl uppercase text-white">Conversation insights</h1>
            <p className="text-sm text-brand-silver mt-1">
              Across every channel. Numbers come from the database; recommendations are a model reading the
              worst transcripts.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {[7, 30, 90].map((option) => (
              <button
                key={option}
                onClick={() => setDays(option)}
                className={`text-xs px-3 py-2 rounded border ${
                  days === option
                    ? "border-brand-purple bg-brand-purple/20 text-white"
                    : "border-white/10 text-brand-silver hover:text-white"
                }`}
              >
                {option}d
              </button>
            ))}
            <button
              onClick={() => load(days)}
              disabled={loading}
              className="text-xs px-3 py-2 rounded border border-white/10 text-brand-silver hover:text-white flex items-center gap-2 disabled:opacity-40"
            >
              <FaSync className={loading ? "animate-spin" : ""} /> Refresh
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-6 border border-red-500/30 bg-red-500/10 text-red-300 rounded px-4 py-3 text-sm">
            {error}
          </div>
        )}

        {m && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
              <Stat label="Conversations" value={String(m.totals.conversations)} />
              <Stat label="Customer messages" value={String(m.totals.customerMessages)} />
              <Stat label="Bot replies" value={String(m.totals.botReplies)} />
              <Stat label="Avg messages / chat" value={m.averageMessagesPerConversation.toFixed(1)} />
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
              <Stat label="Handoff rate" value={pct(m.handoffRate)} tone={rateTone(m.handoffRate, 0.3)} />
              <Stat
                label="Reply failures"
                value={pct(m.failureRate)}
                tone={rateTone(m.failureRate, 0.05)}
                hint="Both providers failed"
              />
              <Stat
                label="Menu fallbacks"
                value={pct(m.menuFallbackRate)}
                tone={rateTone(m.menuFallbackRate, 0.25)}
                hint="Nothing else fitted"
              />
              <Stat
                label="Left unanswered"
                value={String(m.unanswered)}
                tone={m.unanswered > 0 ? "text-yellow-400" : "text-white"}
                hint="Customer spoke last"
              />
            </div>

            <Section title="By channel">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-brand-silver border-b border-white/10">
                      <th className="py-2 pr-4">Channel</th>
                      <th className="py-2 pr-4">Chats</th>
                      <th className="py-2 pr-4">In</th>
                      <th className="py-2 pr-4">Out</th>
                      <th className="py-2 pr-4">Handoffs</th>
                      <th className="py-2 pr-4">Failures</th>
                      <th className="py-2">You replied</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.byChannel.map((c) => (
                      <tr key={c.channel} className="border-b border-white/5">
                        <td className="py-2 pr-4 capitalize">{c.channel}</td>
                        <td className="py-2 pr-4">{c.conversations}</td>
                        <td className="py-2 pr-4">{c.customerMessages}</td>
                        <td className="py-2 pr-4">{c.botReplies}</td>
                        <td className="py-2 pr-4">{c.handoffs}</td>
                        <td className={`py-2 pr-4 ${c.failures > 0 ? "text-yellow-400" : ""}`}>{c.failures}</td>
                        <td className="py-2">{c.humanReplies}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            <Section title="Where replies came from">
              <div className="flex flex-wrap gap-2">
                {Object.entries(m.providerBreakdown)
                  .sort((a, b) => b[1] - a[1])
                  .map(([provider, count]) => (
                    <span
                      key={provider}
                      className="text-xs border border-white/10 rounded-full px-3 py-1.5 text-brand-silver"
                    >
                      {provider} <span className="text-white font-bold">{count}</span>
                    </span>
                  ))}
              </div>
            </Section>

            {Object.keys(m.categoryBreakdown).length > 0 && (
              <Section title="Categories">
                <div className="flex flex-wrap gap-2">
                  {Object.entries(m.categoryBreakdown)
                    .sort((a, b) => b[1] - a[1])
                    .map(([key, count]) => (
                      <span
                        key={key}
                        className="text-xs border border-white/10 rounded-full px-3 py-1.5 text-brand-silver"
                      >
                        {key} <span className="text-white font-bold">{count}</span>
                      </span>
                    ))}
                </div>
              </Section>
            )}

            {data.problems.length > 0 && (
              <Section title={`Conversations worth reading (${data.problems.length})`}>
                <div className="space-y-1.5">
                  {data.problems.map((p) => (
                    <div key={p.conversationId} className="flex items-center gap-3 text-xs">
                      <span className="uppercase text-brand-silver w-20 shrink-0">{p.channel}</span>
                      <span className="text-yellow-400/80 flex-1">{p.reason}</span>
                      <code className="text-brand-silver/50">{p.conversationId.slice(0, 8)}</code>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            <Section title="Recommendations">
              {data.recommendations ? (
                <p className="text-sm leading-relaxed whitespace-pre-wrap text-brand-mist">
                  {data.recommendations}
                </p>
              ) : (
                <div>
                  <p className="text-sm text-brand-silver mb-4">
                    Reads the flagged conversations above and suggests what to change. Costs one model call.
                  </p>
                  <button
                    onClick={() => load(days, true)}
                    disabled={thinking}
                    className="bg-brand-purple disabled:opacity-40 px-4 py-2 rounded text-xs uppercase font-bold flex items-center gap-2"
                  >
                    <FaLightbulb /> {thinking ? "Reading transcripts…" : "Generate recommendations"}
                  </button>
                </div>
              )}
            </Section>
          </>
        )}

        {loading && !m && <p className="text-brand-silver text-sm">Loading…</p>}
      </div>
    </div>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: string; hint?: string }) {
  return (
    <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-4">
      <p className="text-[10px] uppercase tracking-wide text-brand-silver mb-1">{label}</p>
      <p className={`text-2xl font-bold ${tone ?? "text-white"}`}>{value}</p>
      {hint && <p className="text-[10px] text-brand-silver/60 mt-1">{hint}</p>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-8">
      <h2 className="text-xs uppercase tracking-widest text-brand-silver mb-3">{title}</h2>
      <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-4">{children}</div>
    </div>
  );
}
