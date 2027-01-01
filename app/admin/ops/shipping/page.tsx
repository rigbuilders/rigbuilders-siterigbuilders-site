"use client";

import Navbar from "@/components/Navbar";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import { FaTruck, FaSearch, FaBoxOpen, FaMoneyBillWave, FaCheckCircle, FaTimesCircle, FaQuestionCircle, FaChevronDown, FaChevronUp, FaFileInvoice, FaArrowRight, FaClock, FaRupeeSign } from "react-icons/fa";

const inr = (n: any) => Number(n || 0).toLocaleString("en-IN");

type CarrierInfo = { id: string; label: string; supportsCOD: boolean; configured: boolean; isDefault: boolean };
type State = "yes" | "no" | "unknown";
type Svc = { prepaid: State; cod: State; pickup: State; note?: string } | null;

const isCOD = (o: any) => o.payment_mode === "COD" || o.payment_mode === "PARTIAL_COD";
const codAmountOf = (o: any) => Number(o.pending_amount) || Number(o.total_amount) || 0;

const StatePill = ({ label, s }: { label: string; s: State }) => {
  const map: Record<State, { cls: string; icon: ReactNode }> = {
    yes: { cls: "bg-green-500/15 text-green-400 border-green-500/30", icon: <FaCheckCircle size={10} /> },
    no: { cls: "bg-red-500/15 text-red-400 border-red-500/30", icon: <FaTimesCircle size={10} /> },
    unknown: { cls: "bg-white/5 text-gray-400 border-white/15", icon: <FaQuestionCircle size={10} /> },
  };
  const m = map[s];
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${m.cls}`}>
      {m.icon} {label}: {s}
    </span>
  );
};

const timeAgo = (iso: string) => {
  const d = new Date(iso).getTime(); if (!d) return "";
  const h = Math.floor((Date.now() - d) / 3600000);
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
};

export default function ShippingStagePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<any[]>([]);
  const [carriers, setCarriers] = useState<CarrierInfo[]>([]);
  const [defaultCarrierId, setDefaultCarrierId] = useState("delhivery");
  const [query, setQuery] = useState("");
  const [showBooked, setShowBooked] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  // per-expanded-order form state
  const [carrierId, setCarrierId] = useState("delhivery");
  const [weightKg, setWeightKg] = useState("1");
  const [dimL, setDimL] = useState("40");
  const [dimW, setDimW] = useState("40");
  const [dimH, setDimH] = useState("40");
  const [pieces, setPieces] = useState("1");
  const [schedulePickup, setSchedulePickup] = useState(false);
  const [pickupDate, setPickupDate] = useState("");
  const [svc, setSvc] = useState<Svc>(null);
  const [rate, setRate] = useState<{ total: number; transit?: string; note?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const token = async () => (await supabase.auth.getSession()).data.session?.access_token || null;

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || user.email !== "rigbuilders123@gmail.com") { router.push("/"); return; }
      await Promise.all([fetchOrders(), fetchCarriers()]);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchOrders = async () => {
    const { data } = await supabase
      .from("orders")
      .select("*")
      .in("status", ["ready_to_ship"])
      .order("created_at", { ascending: false });
    setOrders(data || []);
  };

  const fetchCarriers = async () => {
    const t = await token();
    const res = await fetch("/api/shipping/carriers", { headers: { Authorization: `Bearer ${t}` } });
    const j = await res.json().catch(() => ({}));
    if (j.carriers) { setCarriers(j.carriers); setDefaultCarrierId(j.defaultCarrierId || "delhivery"); }
  };

  const openOrder = (o: any) => {
    if (expanded === o.id) { setExpanded(null); return; }
    setExpanded(o.id);
    setCarrierId(o.carrier && carriers.some((c) => c.id === o.carrier) ? o.carrier : defaultCarrierId);
    const d = o.box_dimensions || {};
    setWeightKg(String(Number(o.packed_weight_kg) || 1));
    setDimL(String(Number(d.l) || 40)); setDimW(String(Number(d.w) || 40)); setDimH(String(Number(d.h) || 40));
    setPieces(String(Number(d.pieces) || 1));
    setSchedulePickup(false); setPickupDate(""); setSvc(null); setRate(null); setMsg(null);
  };

  const parcel = () => ({ weightKg: Number(weightKg) || 1, dims: { l: Number(dimL) || 40, w: Number(dimW) || 40, h: Number(dimH) || 40, pieces: Number(pieces) || 1 } });

  const checkServiceability = async (o: any) => {
    setBusy("svc"); setMsg(null);
    try {
      const t = await token();
      const res = await fetch("/api/shipping/serviceability", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
        body: JSON.stringify({ carrierId, destPincode: o.shipping_address?.pincode, payment: isCOD(o) ? "cod" : "prepaid", codAmount: codAmountOf(o) }),
      });
      const j = await res.json();
      if (!res.ok) { setMsg({ kind: "err", text: j.error || "Serviceability failed" }); setSvc(null); }
      else setSvc(j.serviceability);
    } finally { setBusy(null); }
  };

  const getRate = async (o: any) => {
    setBusy("rate"); setMsg(null);
    try {
      const t = await token();
      const p = parcel();
      const res = await fetch("/api/shipping/quote", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
        body: JSON.stringify({ carrierId, orderId: o.id, ...p }),
      });
      const j = await res.json();
      if (!res.ok) { setMsg({ kind: "err", text: j.error || "Rate failed" }); setRate(null); }
      else setRate({ total: j.quote?.total || 0, transit: j.quote?.transit, note: j.quote?.note });
    } finally { setBusy(null); }
  };

  const book = async (o: any) => {
    const cInfo = carriers.find((c) => c.id === carrierId);
    const cod = isCOD(o);
    const confirmText = `Book ${cInfo?.label} shipment for ${o.display_id}?\n\n${cod ? `COD — collect ₹${inr(codAmountOf(o))} on delivery` : "Prepaid"}${schedulePickup && pickupDate ? `\nPickup: ${pickupDate}` : ""}`;
    if (!confirm(confirmText)) return;
    setBusy("book"); setMsg(null);
    try {
      const t = await token();
      const p = parcel();
      const res = await fetch("/api/shipping/book", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
        body: JSON.stringify({ orderId: o.id, carrierId, payment: cod ? "cod" : "prepaid", ...p, schedulePickup, pickupDate, pickupReadyTime: "16:00", pickupCloseTime: "19:00" }),
      });
      const j = await res.json();
      if (!res.ok) { setMsg({ kind: "err", text: j.error || "Booking failed" }); if (j.serviceability) setSvc(j.serviceability); }
      else {
        setMsg({ kind: "ok", text: `Booked ${cInfo?.label} — AWB ${j.awb}${j.pickupError ? ` · Pickup: ${j.pickupError}` : j.pickup ? ` · Pickup ${j.pickup.token}` : ""}. Now continue to Docs & Dispatch.` });
        await fetchOrders();
      }
    } finally { setBusy(null); }
  };

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      if (!showBooked && o.awb_number) return false;
      if (!q) return true;
      return [o.display_id, o.full_name, o.phone, o.shipping_address?.pincode].some((v) => (v || "").toString().toLowerCase().includes(q));
    });
  }, [orders, query, showBooked]);

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Loading shipping…</div>;

  const inp = "bg-black border border-white/15 rounded px-3 py-2 text-sm text-white focus:border-brand-purple outline-none";
  const delhivery = carriers.find((c) => c.id === "delhivery");
  const bluedart = carriers.find((c) => c.id === "bluedart");

  const CarrierCard = ({ c, accent }: { c?: CarrierInfo; accent: string }) => {
    if (!c) return null;
    const selected = carrierId === c.id;
    return (
      <button
        onClick={() => c.configured && setCarrierId(c.id)}
        disabled={!c.configured}
        className={`text-left p-3 rounded-lg border transition-colors w-full ${selected ? `${accent} border-transparent` : "bg-black/30 border-white/10 hover:border-white/25"} ${!c.configured ? "opacity-50 cursor-not-allowed" : ""}`}
      >
        <div className="flex items-center justify-between">
          <span className="font-orbitron font-bold text-sm">{c.label}</span>
          <span className="flex items-center gap-1.5">
            {c.isDefault && <span className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-white/15">Default</span>}
            <span className={`w-3.5 h-3.5 rounded-full border ${selected ? "bg-white border-white" : "border-white/40"}`} />
          </span>
        </div>
        <p className="text-[11px] text-gray-300/80 mt-1">
          {c.configured ? (c.supportsCOD ? "Prepaid + COD" : "Prepaid only") : "Not configured — add API credentials"}
        </p>
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-24">
      <Navbar />
      <div className="pt-28 px-6 max-w-5xl mx-auto">
        <div className="flex flex-wrap items-center gap-4 mb-3 border-b border-white/10 pb-6">
          <div className="w-14 h-14 rounded-2xl bg-brand-purple flex items-center justify-center text-2xl"><FaTruck /></div>
          <div>
            <h1 className="font-orbitron text-3xl font-bold">SHIPPING · CARRIER BOOKING</h1>
            <p className="text-gray-400 text-sm">Book the courier for built orders — before Docs &amp; Dispatch.</p>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
              <input type="checkbox" className="accent-brand-purple w-4 h-4" checked={showBooked} onChange={(e) => setShowBooked(e.target.checked)} />
              Show already booked
            </label>
            <div className="relative">
              <FaSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" className={`${inp} pl-9 w-56`} />
            </div>
          </div>
        </div>

        {/* flow breadcrumb */}
        <div className="flex items-center gap-2 text-[11px] text-gray-500 mb-6">
          <span>Built · ready to ship</span><FaArrowRight size={8} />
          <span className="text-brand-purple font-bold">Shipping (you are here)</span><FaArrowRight size={8} />
          <span>Docs &amp; Dispatch</span><FaArrowRight size={8} /><span>Shipped</span>
        </div>

        {view.length === 0 ? (
          <div className="text-center py-20 border border-dashed border-white/15 rounded-xl text-gray-500">
            No built orders waiting for a carrier. {orders.some((o) => o.awb_number) && !showBooked && "Tick “Show already booked” to see dispatched-ready ones."}
          </div>
        ) : (
          <div className="space-y-3">
            {view.map((o) => {
              const cod = isCOD(o);
              const isOpen = expanded === o.id;
              const sa = o.shipping_address || {};
              return (
                <div key={o.id} className="bg-[#1A1A1A] border border-white/10 rounded-xl overflow-hidden">
                  <button onClick={() => openOrder(o)} className="w-full text-left p-4 flex flex-wrap items-center gap-3 hover:bg-white/[0.02]">
                    <span className="font-orbitron font-bold">{o.display_id || o.id.slice(0, 8)}</span>
                    {cod ? (
                      <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded border bg-orange-500/15 text-orange-400 border-orange-500/30 flex items-center gap-1"><FaMoneyBillWave size={9} /> COD ₹{inr(codAmountOf(o))}</span>
                    ) : (
                      <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded border bg-green-500/15 text-green-400 border-green-500/30">Prepaid</span>
                    )}
                    {o.awb_number && <span className="text-[10px] font-mono text-cyan-300 border border-cyan-500/40 px-1.5 rounded">{o.carrier} · {o.awb_number}</span>}
                    <span className="text-sm text-gray-400">{o.full_name || "Guest"}</span>
                    <span className="text-[11px] text-gray-500">{sa.city || "—"} · {sa.pincode || "—"}</span>
                    <span className="text-[11px] text-gray-500 flex items-center gap-1"><FaClock size={9} /> {timeAgo(o.created_at)}</span>
                    <span className="ml-auto flex items-center gap-3">
                      <span className="font-orbitron font-bold">₹{inr(o.total_amount)}</span>
                      {isOpen ? <FaChevronUp className="text-gray-500" /> : <FaChevronDown className="text-gray-500" />}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="px-4 pb-4 border-t border-white/5 pt-4 space-y-4">
                      {/* consignee */}
                      <div className="bg-black/30 rounded-lg p-3 text-sm">
                        <h4 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-1 flex items-center gap-2"><FaBoxOpen size={11} /> Deliver to</h4>
                        <p className="text-white">{sa.fullName || sa.name || o.full_name}</p>
                        <p className="text-gray-400 text-xs">{[sa.addressLine1 || sa.address, sa.addressLine2, sa.city, sa.state, sa.pincode].filter(Boolean).join(", ")}</p>
                        <p className="text-gray-500 text-xs">{sa.phone || o.phone}</p>
                      </div>

                      {/* carrier choice — two separate sections */}
                      <div className="grid md:grid-cols-2 gap-3">
                        <div>
                          <h4 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-2">Delhivery (default)</h4>
                          <CarrierCard c={delhivery} accent="bg-brand-purple text-white" />
                        </div>
                        <div>
                          <h4 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-2">Blue Dart</h4>
                          <CarrierCard c={bluedart} accent="bg-blue-600 text-white" />
                        </div>
                      </div>

                      {cod && (
                        <p className="text-[11px] text-orange-300/90 flex items-center gap-2">
                          <FaMoneyBillWave size={11} /> COD order — collect ₹{inr(codAmountOf(o))}. Booking is blocked if the chosen carrier can’t do COD to {sa.pincode}.
                        </p>
                      )}

                      {/* parcel */}
                      <div>
                        <h4 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-2">Parcel</h4>
                        <div className="flex flex-wrap gap-2">
                          <label className="text-xs text-gray-400">Weight (kg)<input value={weightKg} onChange={(e) => setWeightKg(e.target.value)} className={`${inp} w-20 block mt-1`} /></label>
                          <label className="text-xs text-gray-400">L<input value={dimL} onChange={(e) => setDimL(e.target.value)} className={`${inp} w-16 block mt-1`} /></label>
                          <label className="text-xs text-gray-400">W<input value={dimW} onChange={(e) => setDimW(e.target.value)} className={`${inp} w-16 block mt-1`} /></label>
                          <label className="text-xs text-gray-400">H<input value={dimH} onChange={(e) => setDimH(e.target.value)} className={`${inp} w-16 block mt-1`} /></label>
                          <label className="text-xs text-gray-400">Pieces<input value={pieces} onChange={(e) => setPieces(e.target.value)} className={`${inp} w-16 block mt-1`} /></label>
                        </div>
                      </div>

                      {/* actions */}
                      <div className="flex flex-wrap items-center gap-2">
                        <button onClick={() => checkServiceability(o)} disabled={!!busy} className="px-3 py-2 border border-white/15 text-gray-200 hover:bg-white hover:text-black rounded text-xs font-bold uppercase disabled:opacity-40">
                          {busy === "svc" ? "Checking…" : "Check serviceability"}
                        </button>
                        <button onClick={() => getRate(o)} disabled={!!busy} className="px-3 py-2 border border-white/15 text-gray-200 hover:bg-white hover:text-black rounded text-xs font-bold uppercase disabled:opacity-40 flex items-center gap-1">
                          <FaRupeeSign size={10} /> {busy === "rate" ? "Pricing…" : "Get rate"}
                        </button>
                        <label className="flex items-center gap-2 text-xs text-gray-300 ml-2">
                          <input type="checkbox" className="accent-brand-purple w-4 h-4" checked={schedulePickup} onChange={(e) => setSchedulePickup(e.target.checked)} />
                          Schedule pickup
                        </label>
                        {schedulePickup && <input type="date" value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} className={`${inp} w-40`} />}
                        <button onClick={() => book(o)} disabled={!!busy || !!o.awb_number} className="ml-auto px-5 py-2.5 bg-brand-purple hover:bg-white hover:text-black text-white font-bold uppercase rounded text-sm disabled:opacity-40 flex items-center gap-2">
                          <FaTruck /> {o.awb_number ? "Booked" : busy === "book" ? "Booking…" : "Book shipment"}
                        </button>
                      </div>

                      {/* results */}
                      {svc && (
                        <div className="flex flex-wrap items-center gap-2">
                          <StatePill label="Prepaid" s={svc.prepaid} />
                          <StatePill label="COD" s={svc.cod} />
                          <StatePill label="Pickup" s={svc.pickup} />
                          {svc.note && <span className="text-[11px] text-gray-500">{svc.note}</span>}
                        </div>
                      )}
                      {rate && (
                        <p className="text-sm text-gray-300">
                          Estimated charge: <span className="font-orbitron font-bold text-white">{rate.total ? `₹${inr(rate.total)}` : "—"}</span>
                          {rate.transit && <span className="text-gray-500"> · transit {rate.transit}</span>}
                          {rate.note && <span className="text-[11px] text-gray-500 block">{rate.note}</span>}
                        </p>
                      )}
                      {msg && (
                        <div className={`text-sm rounded-lg p-3 border ${msg.kind === "ok" ? "bg-green-500/10 border-green-500/30 text-green-300" : "bg-red-500/10 border-red-500/30 text-red-300"}`}>
                          {msg.text}
                          {msg.kind === "ok" && (
                            <Link href="/admin/ops/documents" className="ml-2 underline hover:text-white inline-flex items-center gap-1">
                              <FaFileInvoice size={10} /> Go to Docs &amp; Dispatch <FaArrowRight size={9} />
                            </Link>
                          )}
                        </div>
                      )}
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
