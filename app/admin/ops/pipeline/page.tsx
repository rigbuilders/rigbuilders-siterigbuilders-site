"use client";

import Navbar from "@/components/Navbar";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import { FaStream, FaSearch, FaBoxOpen, FaTruck, FaTools, FaCheck, FaChevronDown, FaChevronUp, FaMoneyBillWave, FaClock, FaFileInvoice, FaArrowRight } from "react-icons/fa";

const inr = (n: any) => Number(n || 0).toLocaleString("en-IN");

const STATUS: Record<string, { label: string; cls: string }> = {
  new: { label: "New", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
  processing: { label: "Processing", cls: "bg-blue-500/15 text-blue-400 border-blue-500/30" },
  payment_received: { label: "Processing", cls: "bg-blue-500/15 text-blue-400 border-blue-500/30" },
  procurement: { label: "Procurement", cls: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30" },
  assembly: { label: "Assembly", cls: "bg-purple-500/15 text-purple-400 border-purple-500/30" },
  ready_to_ship: { label: "Built · ready to ship", cls: "bg-green-500/15 text-green-400 border-green-500/30" },
  shipped: { label: "Shipped", cls: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30" },
  delivered: { label: "Delivered", cls: "bg-teal-500/15 text-teal-400 border-teal-500/30" },
  cancelled: { label: "Cancelled", cls: "bg-red-500/15 text-red-400 border-red-500/30" },
};
const statusMeta = (s: string) => STATUS[s] || { label: (s || "—").replace(/_/g, " "), cls: "bg-white/5 text-gray-300 border-white/15" };

const STAGE_ORDER = ["processing", "procurement", "assembly", "ready_to_ship", "shipped", "delivered"];
const nextStage = (s: string) => {
  const norm = s === "payment_received" || s === "new" ? "processing" : s;
  const i = STAGE_ORDER.indexOf(norm);
  return i >= 0 && i < STAGE_ORDER.length - 1 ? STAGE_ORDER[i + 1] : null;
};

const payLabel = (o: any) => {
  const m = (o.payment_mode || "").toUpperCase();
  if (m === "COD") return "Cash on delivery";
  if (m === "PARTIAL_COD") return "Partial COD";
  if (m === "CASH/UPI") return "Cash / UPI (offline)";
  if (m === "AMAZON_PAY") return "Amazon";
  if (!m) return "—";
  return "Online (prepaid)";
};
const timeAgo = (iso: string) => {
  const d = new Date(iso).getTime(); if (!d) return "";
  const s = Math.floor((Date.now() - d) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24); if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
};

export default function PipelinePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [serialInput, setSerialInput] = useState<Record<string, string>>({});

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || user.email !== "rigbuilders123@gmail.com") { router.push("/"); return; }
      await fetchOrders();
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchOrders = async () => {
    const { data } = await supabase
      .from("orders")
      .select("*, procurement_items ( id, product_name, status, serial_number )")
      .order("created_at", { ascending: false });
    setOrders(data || []);
  };

  // ---- stage actions (consolidated from procurement / builds / documents) ----
  const patchOrder = async (id: string, patch: any) => {
    const { error } = await supabase.from("orders").update(patch).eq("id", id);
    if (error) { alert(error.message); return false; }
    await fetchOrders();
    return true;
  };

  const receiveItem = async (item: any) => {
    const serial = (serialInput[item.id] || "").trim();
    const { error } = await supabase.from("procurement_items").update({ status: "received", serial_number: serial || null }).eq("id", item.id);
    if (error) { alert(error.message); return; }
    await fetchOrders();
  };

  // Set the status first (always works), then try to stamp a build ID. The
  // build_id column is optional — if it isn't in the DB yet, assembly still
  // starts and we just skip the ID instead of erroring.
  const setBuildId = async (id: string, buildId: string) => {
    const { error } = await supabase.from("orders").update({ build_id: buildId }).eq("id", id);
    if (!error) await fetchOrders();
  };
  const startBuild = async (o: any) => {
    const ok = await patchOrder(o.id, { status: "assembly" });
    if (ok && !o.build_id) await setBuildId(o.id, `BLD-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`);
  };
  const toggleQC = (o: any, field: string) => {
    const safe = o.build_qc_status || { post: false, cable_mgmt: false, os: false, stress_test: false };
    patchOrder(o.id, { build_qc_status: { ...safe, [field]: !safe[field] } });
  };
  const finishBuild = (o: any) => { if (confirm("Mark build complete?")) patchOrder(o.id, { status: "ready_to_ship" }); };
  const markShipped = (o: any) => {
    const awb = prompt("AWB / tracking number (optional):", o.awb_number || "");
    if (awb === null) return;
    patchOrder(o.id, { status: "shipped", awb_number: awb || o.awb_number || null, shipping_address: { ...(o.shipping_address || {}), tracking_id: awb || o.awb_number || null } });
  };
  const advance = async (o: any) => {
    const nxt = nextStage(o.status);
    if (!nxt) { alert("Already at the final stage."); return; }
    if (!confirm(`Move ${o.display_id} to "${nxt.replace(/_/g, " ")}"?`)) return;
    const ok = await patchOrder(o.id, { status: nxt });
    if (ok && nxt === "assembly" && !o.build_id) await setBuildId(o.id, `BLD-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`);
  };

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      if (!showDone && ["delivered", "cancelled"].includes(o.status)) return false;
      if (!q) return true;
      return [o.display_id, o.full_name, o.phone, o.awb_number].some((v) => (v || "").toString().toLowerCase().includes(q));
    });
  }, [orders, query, showDone]);

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Loading pipeline…</div>;

  const inp = "bg-black border border-white/15 rounded px-3 py-2 text-sm text-white focus:border-brand-purple outline-none";

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-24">
      <Navbar />
      <div className="pt-28 px-6 max-w-5xl mx-auto">
        <div className="flex flex-wrap items-center gap-4 mb-6 border-b border-white/10 pb-6">
          <div className="w-14 h-14 rounded-2xl bg-brand-purple flex items-center justify-center text-2xl"><FaStream /></div>
          <div>
            <h1 className="font-orbitron text-3xl font-bold">FULFILMENT PIPELINE</h1>
            <p className="text-gray-400 text-sm">Run every stage from one page — receive, build, dispatch.</p>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
              <input type="checkbox" className="accent-brand-purple w-4 h-4" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
              Show delivered / cancelled
            </label>
            <div className="relative">
              <FaSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" className={`${inp} pl-9 w-56`} />
            </div>
          </div>
        </div>

        {view.length === 0 ? (
          <div className="text-center py-20 border border-dashed border-white/15 rounded-xl text-gray-500">No active orders.</div>
        ) : (
          <div className="space-y-3">
            {view.map((o) => {
              const meta = statusMeta(o.status);
              const items = o.procurement_items || [];
              const allReceived = items.length > 0 && items.every((i: any) => i.status === "received");
              const isOpen = expanded === o.id;
              const qc = o.build_qc_status || { post: false, cable_mgmt: false, os: false, stress_test: false };
              const nxt = nextStage(o.status);
              return (
                <div key={o.id} className="bg-[#1A1A1A] border border-white/10 rounded-xl overflow-hidden">
                  {/* Header row (click to expand) */}
                  <button onClick={() => setExpanded(isOpen ? null : o.id)} className="w-full text-left p-4 flex flex-wrap items-center gap-3 hover:bg-white/[0.02]">
                    <span className="font-orbitron font-bold">{o.display_id || o.id.slice(0, 8)}</span>
                    <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${meta.cls}`}>{meta.label}</span>
                    {o.build_id && <span className="text-[10px] font-mono text-brand-purple border border-brand-purple/50 px-1.5 rounded">{o.build_id}</span>}
                    <span className="text-sm text-gray-400">{o.full_name || "Guest"}</span>
                    <span className="text-[11px] text-gray-500 flex items-center gap-1"><FaClock size={9} /> {timeAgo(o.created_at)}</span>
                    <span className="ml-auto flex items-center gap-3">
                      <span className="text-[11px] text-gray-400 flex items-center gap-1"><FaMoneyBillWave size={10} /> {payLabel(o)}</span>
                      <span className="font-orbitron font-bold">₹{inr(o.total_amount)}</span>
                      {isOpen ? <FaChevronUp className="text-gray-500" /> : <FaChevronDown className="text-gray-500" />}
                    </span>
                  </button>

                  {/* Expanded stage panel */}
                  {isOpen && (
                    <div className="px-4 pb-4 border-t border-white/5">
                      <div className="grid md:grid-cols-2 gap-5 pt-4">
                        {/* Parts / receive */}
                        <div className="bg-black/30 rounded-lg p-3">
                          <h4 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-2 flex items-center gap-2"><FaBoxOpen size={11} /> Parts ({items.length})</h4>
                          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                            {items.length === 0 && <p className="text-xs text-gray-600">No procurement items.</p>}
                            {items.map((it: any) => (
                              <div key={it.id} className="text-sm">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-white truncate">{it.product_name}</span>
                                  <span className={`text-[10px] font-bold px-1.5 rounded shrink-0 ${it.status === "received" ? "bg-green-500/15 text-green-400" : "bg-yellow-500/15 text-yellow-400"}`}>
                                    {it.status === "received" ? (it.serial_number || "received") : it.status}
                                  </span>
                                </div>
                                {it.status !== "received" && (
                                  <div className="flex gap-2 mt-1">
                                    <input placeholder="serial (optional)" onChange={(e) => setSerialInput((s) => ({ ...s, [it.id]: e.target.value }))}
                                      className="flex-1 bg-black border border-white/10 rounded px-2 py-1 text-xs focus:border-brand-purple outline-none" />
                                    <button onClick={() => receiveItem(it)} className="px-3 bg-yellow-500 hover:bg-yellow-400 text-black rounded text-xs font-bold">Receive</button>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Stage actions */}
                        <div className="flex flex-col gap-3">
                          <h4 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold flex items-center gap-2"><FaTools size={11} /> Stage actions</h4>

                          {o.status === "assembly" ? (
                            <>
                              <div className="grid grid-cols-2 gap-2">
                                {["post", "cable_mgmt", "os", "stress_test"].map((c) => (
                                  <label key={c} className={`flex items-center gap-2 p-2 rounded border cursor-pointer text-xs ${qc[c] ? "bg-green-500/20 border-green-500 text-green-400" : "bg-white/5 border-white/10 text-gray-300"}`}>
                                    <input type="checkbox" className="hidden" checked={!!qc[c]} onChange={() => toggleQC(o, c)} />
                                    <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center ${qc[c] ? "bg-green-500 border-green-500 text-black" : "border-white/30"}`}>{qc[c] && <FaCheck size={8} />}</span>
                                    {c.replace("_", " ")}
                                  </label>
                                ))}
                              </div>
                              <button onClick={() => finishBuild(o)} className="w-full py-2.5 bg-green-500 hover:bg-white hover:text-black text-black font-bold uppercase rounded text-sm">Finish build → ready to ship</button>
                            </>
                          ) : (o.status === "processing" || o.status === "payment_received" || o.status === "procurement") ? (
                            <button onClick={() => startBuild(o)} className="w-full py-2.5 bg-brand-purple hover:bg-white hover:text-black text-white font-bold uppercase rounded text-sm">
                              Start assembly{!allReceived ? " (parts pending)" : ""}
                            </button>
                          ) : o.status === "ready_to_ship" ? (
                            <>
                              <Link href="/admin/ops/shipping" className="w-full py-2.5 bg-brand-purple hover:bg-white hover:text-black text-white font-bold uppercase rounded text-sm flex items-center justify-center gap-2">
                                <FaTruck /> {o.awb_number ? `Booked (${o.carrier} ${o.awb_number})` : "Book carrier → Shipping"}
                              </Link>
                              <button onClick={() => markShipped(o)} className="w-full py-2 border border-white/15 text-gray-300 hover:bg-white hover:text-black font-bold uppercase rounded text-xs">Mark shipped (manual)</button>
                            </>
                          ) : (
                            <p className="text-xs text-gray-500">No stage action — order is {statusMeta(o.status).label.toLowerCase()}.</p>
                          )}

                          {nxt && (
                            <button onClick={() => advance(o)} className="w-full py-2 border border-white/15 text-gray-300 hover:bg-white hover:text-black font-bold uppercase rounded text-xs transition-colors flex items-center justify-center gap-2">
                              Advance to {nxt.replace(/_/g, " ")} <FaArrowRight size={10} />
                            </button>
                          )}

                          <Link href="/admin/ops/documents" className="text-[11px] text-gray-500 hover:text-brand-purple flex items-center gap-1 justify-center mt-1">
                            <FaFileInvoice size={10} /> Invoice &amp; Blue Dart AWB on Docs & Dispatch →
                          </Link>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
