"use client";

import Navbar from "@/components/Navbar";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import { FaClipboardList, FaSearch, FaBoxOpen, FaTruck, FaMoneyBillWave, FaClock, FaTools } from "react-icons/fa";

const inr = (n: any) => Number(n || 0).toLocaleString("en-IN");

// Status → label + chip styling. Unlisted statuses fall back to a neutral chip.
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

// An order counts as "built" once it has a build ID or has reached ready-to-ship
// or beyond. These float to the top and get a highlighted card.
const isBuilt = (o: any) => !!o.build_id || ["ready_to_ship", "shipped", "delivered"].includes(o.status);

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
  const d = new Date(iso).getTime();
  if (!d) return "";
  const s = Math.floor((Date.now() - d) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
};
const fmtWhen = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function OrdersOverviewPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [builtFirst, setBuiltFirst] = useState(true);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || user.email !== "rigbuilders123@gmail.com") { router.push("/"); return; }
      await fetchOrders();
      setLoading(false);
      const channel = supabase
        .channel("orders-overview-live")
        .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, (payload: any) => {
          if (payload.eventType === "INSERT") fetchOrders();
          else if (payload.eventType === "UPDATE") setOrders((prev) => prev.map((o) => (o.id === payload.new.id ? { ...o, ...payload.new } : o)));
          else if (payload.eventType === "DELETE") setOrders((prev) => prev.filter((o) => o.id !== payload.old.id));
        })
        .subscribe();
      return () => { supabase.removeChannel(channel); };
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchOrders = async () => {
    const { data } = await supabase.from("orders").select("*").order("created_at", { ascending: false });
    setOrders(data || []);
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: orders.length, built: orders.filter(isBuilt).length };
    for (const o of orders) { const k = o.status || "unknown"; c[k] = (c[k] || 0) + 1; }
    return c;
  }, [orders]);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = orders.filter((o) => {
      if (filter === "built") { if (!isBuilt(o)) return false; }
      else if (filter !== "all" && o.status !== filter) return false;
      if (!q) return true;
      return [o.display_id, o.full_name, o.email, o.phone, o.invoice_no, o.awb_number].some((v) => (v || "").toString().toLowerCase().includes(q));
    });
    list = [...list].sort((a, b) => {
      if (builtFirst) { const d = Number(isBuilt(b)) - Number(isBuilt(a)); if (d) return d; }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
    return list;
  }, [orders, query, filter, builtFirst]);

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Loading orders…</div>;

  const inp = "bg-black border border-white/15 rounded px-3 py-2 text-sm text-white focus:border-brand-purple outline-none";
  const chips: { k: string; label: string }[] = [
    { k: "all", label: "All" },
    { k: "built", label: "Built" },
    { k: "new", label: "New" },
    { k: "processing", label: "Processing" },
    { k: "procurement", label: "Procurement" },
    { k: "assembly", label: "Assembly" },
    { k: "ready_to_ship", label: "Ready to ship" },
    { k: "shipped", label: "Shipped" },
    { k: "delivered", label: "Delivered" },
    { k: "cancelled", label: "Cancelled" },
  ];

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-24">
      <Navbar />
      <div className="pt-28 px-6 max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center gap-4 mb-6 border-b border-white/10 pb-6">
          <div className="w-14 h-14 rounded-2xl bg-brand-purple flex items-center justify-center text-2xl"><FaClipboardList /></div>
          <div>
            <h1 className="font-orbitron text-3xl font-bold">ORDERS OVERVIEW</h1>
            <p className="text-gray-400 text-sm">{orders.length} orders · {counts.built || 0} built</p>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
              <input type="checkbox" className="accent-green-500 w-4 h-4" checked={builtFirst} onChange={(e) => setBuiltFirst(e.target.checked)} />
              Built orders on top
            </label>
            <div className="relative">
              <FaSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ID, name, phone, AWB…" className={`${inp} pl-9 w-64`} />
            </div>
          </div>
        </div>

        {/* Status filter chips */}
        <div className="flex flex-wrap gap-2 mb-6">
          {chips.map((c) => (
            <button key={c.k} onClick={() => setFilter(c.k)}
              className={`text-xs font-bold px-3 py-1.5 rounded-full border transition-colors ${filter === c.k ? "bg-brand-purple text-white border-brand-purple" : "border-white/15 text-gray-300 hover:bg-white/5"}`}>
              {c.label}{counts[c.k] != null ? <span className="opacity-60"> · {counts[c.k]}</span> : null}
            </button>
          ))}
        </div>

        {view.length === 0 ? (
          <div className="text-center py-20 border border-dashed border-white/15 rounded-xl text-gray-500">No orders match.</div>
        ) : (
          <div className="space-y-3">
            {view.map((o) => {
              const built = isBuilt(o);
              const meta = statusMeta(o.status);
              const items = Array.isArray(o.items) ? o.items : [];
              const partial = (o.payment_mode || "").toUpperCase() === "PARTIAL_COD" || Number(o.pending_amount) > 0;
              return (
                <div key={o.id} className={`rounded-xl p-5 border transition-colors ${built ? "bg-green-500/5 border-green-500/40 border-l-4 border-l-green-500" : "bg-[#1A1A1A] border-white/10"}`}>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    {/* Left: identity + status */}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-orbitron font-bold text-lg">{o.display_id || o.id.slice(0, 8)}</span>
                        <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${meta.cls}`}>{meta.label}</span>
                        {built && <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-green-500 text-black flex items-center gap-1"><FaTools size={9} /> Built</span>}
                        {o.build_id && <span className="text-[10px] font-mono text-brand-purple border border-brand-purple/50 px-1.5 rounded">{o.build_id}</span>}
                      </div>
                      <div className="text-sm text-gray-300 mt-1">{o.full_name || "Guest"}{o.phone ? <span className="text-gray-500"> · {o.phone}</span> : null}</div>
                      <div className="text-[11px] text-gray-500 mt-1 flex items-center gap-1"><FaClock size={10} /> {timeAgo(o.created_at)} · {fmtWhen(o.created_at)}</div>
                    </div>

                    {/* Right: money + payment */}
                    <div className="text-right shrink-0">
                      <div className="font-orbitron font-bold text-xl">₹{inr(o.total_amount)}</div>
                      <div className="text-[11px] mt-1 flex items-center justify-end gap-1 text-gray-400"><FaMoneyBillWave size={11} /> {payLabel(o)}</div>
                      {partial && <div className="text-[10px] text-yellow-400 font-bold mt-0.5">Pending ₹{inr(o.pending_amount)} · paid ₹{inr(o.amount_paid)}</div>}
                    </div>
                  </div>

                  {/* Footer: items + fulfilment refs */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 pt-3 border-t border-white/5 text-[11px] text-gray-500">
                    <span className="flex items-center gap-1"><FaBoxOpen size={10} /> {items.length} item{items.length === 1 ? "" : "s"}{items.length ? `: ${items.slice(0, 3).map((i: any) => i.name || i.product_name).filter(Boolean).join(", ")}${items.length > 3 ? "…" : ""}` : ""}</span>
                    {o.invoice_no && <span>Invoice {o.invoice_no}</span>}
                    {o.awb_number && <span className="flex items-center gap-1"><FaTruck size={10} /> AWB {o.awb_number}</span>}
                    {o.source && <span className="uppercase">{o.source}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
