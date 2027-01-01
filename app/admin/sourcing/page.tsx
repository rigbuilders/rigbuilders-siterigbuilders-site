"use client";

import Navbar from "@/components/Navbar";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import { FaInbox, FaClock, FaExclamationTriangle, FaArrowRight } from "react-icons/fa";

const STATUS: Record<string, { label: string; cls: string }> = {
  awaiting_distributor: { label: "Awaiting distributor", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
  needs_brand: { label: "Needs brand", cls: "bg-orange-500/15 text-orange-400 border-orange-500/30" },
  awaiting_approval: { label: "Awaiting approval", cls: "bg-blue-500/15 text-blue-400 border-blue-500/30" },
  approved: { label: "Approved", cls: "bg-green-500/15 text-green-400 border-green-500/30" },
  revision_requested: { label: "Revision requested", cls: "bg-purple-500/15 text-purple-400 border-purple-500/30" },
  closed: { label: "Closed", cls: "bg-white/5 text-gray-400 border-white/15" },
};
const statusMeta = (s: string) => STATUS[s] || { label: (s || "—").replace(/_/g, " "), cls: "bg-white/5 text-gray-300 border-white/15" };

function sla(ms: number | null): { text: string; cls: string } {
  if (ms === null) return { text: "no SLA", cls: "text-gray-500" };
  const overdue = ms < 0;
  const h = Math.floor(Math.abs(ms) / 3_600_000);
  const m = Math.floor((Math.abs(ms) % 3_600_000) / 60_000);
  const t = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return overdue ? { text: `${t} overdue`, cls: "text-red-400 font-bold" } : { text: `${t} left`, cls: h < 1 ? "text-amber-400" : "text-gray-300" };
}

export default function SourcingInboxPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<any[]>([]);
  const [filter, setFilter] = useState("open");

  const authToken = async () => (await supabase.auth.getSession()).data.session?.access_token || null;

  const load = async () => {
    const token = await authToken();
    const res = await fetch("/api/admin/sourcing", { headers: { Authorization: `Bearer ${token}` } });
    const j = await res.json().catch(() => ({}));
    if (res.ok) setRows(j.requests || []);
  };

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || user.email !== "rigbuilders123@gmail.com") { router.push("/"); return; }
      await load();
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const view = useMemo(() => {
    if (filter === "all") return rows;
    if (filter === "open") return rows.filter((r) => ["awaiting_distributor", "needs_brand", "awaiting_approval"].includes(r.status));
    return rows.filter((r) => r.status === filter);
  }, [rows, filter]);

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Loading…</div>;

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-24">
      <Navbar />
      <div className="pt-28 px-6 max-w-5xl mx-auto">
        <div className="flex items-center gap-4 mb-6 border-b border-white/10 pb-6">
          <div className="w-14 h-14 rounded-2xl bg-amber-500 flex items-center justify-center text-2xl text-black"><FaInbox /></div>
          <div>
            <h1 className="font-orbitron text-3xl font-bold">SOURCING INBOX</h1>
            <p className="text-gray-400 text-sm">Distributor requests · overdue first</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mb-6">
          {["open", "all", "awaiting_distributor", "needs_brand", "awaiting_approval", "approved", "closed"].map((k) => (
            <button key={k} onClick={() => setFilter(k)} className={`text-xs font-bold px-3 py-1.5 rounded-full border transition-colors ${filter === k ? "bg-amber-500 text-black border-amber-500" : "border-white/15 text-gray-300 hover:bg-white/5"}`}>
              {k === "open" ? "Open" : k === "all" ? "All" : statusMeta(k).label}
            </button>
          ))}
        </div>

        {view.length === 0 ? (
          <div className="text-center py-20 border border-dashed border-white/15 rounded-xl text-gray-500">Nothing here.</div>
        ) : (
          <div className="space-y-3">
            {view.map((r) => {
              const meta = statusMeta(r.status);
              const s = sla(r.slaMsRemaining);
              return (
                <Link key={r.id} href={`/admin/sourcing/${r.id}`} className={`block rounded-xl p-4 border transition-colors hover:bg-white/[0.03] ${r.overdue ? "bg-red-500/5 border-red-500/40 border-l-4 border-l-red-500" : "bg-[#1A1A1A] border-white/10"}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${meta.cls}`}>{meta.label}</span>
                    <span className="text-sm text-gray-300">{r.customerExternalId || "unknown"} <span className="text-gray-500">({r.customerChannel || "?"})</span></span>
                    <span className="ml-auto flex items-center gap-2 text-xs">
                      {r.overdue && <FaExclamationTriangle className="text-red-400" />}
                      <FaClock size={10} className="text-gray-500" />
                      <span className={s.cls}>{s.text}</span>
                      <FaArrowRight className="text-gray-600" />
                    </span>
                  </div>
                  <div className="text-[12px] text-gray-400 mt-2 truncate">{(r.requestedParts || []).join(" · ") || "no parts listed"}</div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
