"use client";

import Navbar from "@/components/Navbar";
import { useEffect, useState, useCallback } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter, useParams } from "next/navigation";
import { toast } from "sonner";
import { FaClipboardCheck, FaTruck, FaFileInvoiceDollar, FaCheckCircle, FaExclamationTriangle } from "react-icons/fa";

const inr = (n: any) => `₹${Number(n || 0).toLocaleString("en-IN")}`;
const CATS = ["cpu","gpu","motherboard","ram","storage","psu","cabinet","cooler","monitor","keyboard","mouse","combo","mousepad","usb","prebuilt"];

export default function SourcingReviewPage() {
  const router = useRouter();
  const params = useParams();
  const id = String(params?.id || "");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<any>(null);
  const [rawReply, setRawReply] = useState("");

  const authToken = async () => (await supabase.auth.getSession()).data.session?.access_token || null;

  const load = useCallback(async () => {
    const token = await authToken();
    const res = await fetch(`/api/admin/sourcing/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await res.json().catch(() => ({}));
    if (res.ok) { setData(j); setRawReply(j.distributorReply || ""); }
    else toast.error(j.error || "Failed to load");
  }, [id]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || user.email !== "rigbuilders123@gmail.com") { router.push("/"); return; }
      await load();
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const post = async (path: string, body?: any) => {
    const token = await authToken();
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || "Request failed");
    return j;
  };

  const dispatch = async () => { setBusy(true); try { await post(`/api/admin/sourcing/${id}/dispatch`); toast.success("Dispatched — SLA clock started"); await load(); } catch (e: any) { toast.error(e.message); } setBusy(false); };
  const reparse = async () => { setBusy(true); try { const j = await post(`/api/admin/sourcing/${id}/reparse`, { distributorReply: rawReply }); toast.success(`Parsed ${j.coverage?.parsed}/${j.coverage?.requested} lines`); await load(); } catch (e: any) { toast.error(e.message); } setBusy(false); };

  const resolve = async (lineId: string, body: any) => {
    setBusy(true);
    try { await post(`/api/admin/sourcing/${id}/lines/${lineId}/resolve`, body); await load(); }
    catch (e: any) { toast.error(e.message); }
    setBusy(false);
  };
  const draftProduct = (line: any) => {
    const category = window.prompt(`Category for "${line.offered}" (${CATS.join(", ")}):`, line.resolution?.category || "gpu");
    if (!category) return;
    const cost = window.prompt("Distributor price (cost ₹):", String(line.price ?? ""));
    if (cost == null) return;
    resolve(line.lineId, { action: "draft", nickname: line.offered, category: category.trim(), cost: Number(cost) });
  };
  const markManual = (line: any) => {
    const cost = window.prompt(`One-time price for "${line.offered}" (₹):`, String(line.price ?? ""));
    if (cost == null) return;
    resolve(line.lineId, { action: "manual", name: line.offered, cost: Number(cost) });
  };
  const editCost = (line: any) => {
    const cost = window.prompt("Cost ₹:", String(line.resolution?.cost ?? line.price ?? ""));
    if (cost == null) return;
    resolve(line.lineId, { action: "cost", cost: Number(cost) });
  };

  const toQuotation = async () => {
    setBusy(true);
    try { const j = await post(`/api/admin/sourcing/${id}/to-quotation`); toast.success("Draft quotation built"); router.push(`/admin/quotations/review/${j.quotationId}`); }
    catch (e: any) { toast.error(e.message); setBusy(false); }
  };

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Loading…</div>;
  if (!data) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-gray-400">Not found.</div>;

  const req = data.request;
  const lines: any[] = data.lines || [];
  const resolvedCount = lines.filter((l) => l.resolution).length;

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-24">
      <Navbar />
      <div className="pt-28 px-6 max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center gap-4 mb-6 border-b border-white/10 pb-6">
          <div className="w-14 h-14 rounded-2xl bg-amber-500 flex items-center justify-center text-2xl text-black"><FaClipboardCheck /></div>
          <div>
            <h1 className="font-orbitron text-3xl font-bold">REPLY REVIEW</h1>
            <p className="text-gray-400 text-sm">{req.customerExternalId} ({req.customerChannel}) · status: {req.status}</p>
          </div>
          <div className="ml-auto flex gap-2">
            {!req.dispatchedAt && <button onClick={dispatch} disabled={busy} className="px-4 py-2.5 bg-amber-500 text-black rounded-lg text-sm font-bold hover:bg-amber-400 disabled:opacity-50 flex items-center gap-2"><FaTruck /> Dispatch</button>}
            <button onClick={toQuotation} disabled={busy || resolvedCount === 0} className="px-4 py-2.5 bg-cyan-500 text-black rounded-lg text-sm font-bold hover:bg-cyan-400 disabled:opacity-50 flex items-center gap-2"><FaFileInvoiceDollar /> Build draft quotation</button>
          </div>
        </div>

        {/* Requested + coverage */}
        <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-4 mb-5 text-sm">
          <span className="text-[11px] uppercase tracking-wider text-gray-400 font-bold">Requested</span>
          <div className="text-gray-300 mt-1">{(req.requestedParts || []).join(" · ")}</div>
          <div className="mt-2 text-xs">
            <span className={data.coverage.parsed < data.coverage.requested ? "text-amber-400 font-bold" : "text-gray-500"}>
              Parser read {data.coverage.parsed} of {data.coverage.requested} lines{data.coverage.parsed < data.coverage.requested ? " — check the raw reply for the rest" : ""}
            </span>
            <span className="text-gray-500"> · {resolvedCount} of {lines.length} resolved</span>
          </div>
        </div>

        <div className="grid lg:grid-cols-2 gap-5">
          {/* Raw reply */}
          <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-4">
            <h3 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-2">Distributor's raw reply</h3>
            <textarea value={rawReply} onChange={(e) => setRawReply(e.target.value)} rows={12} placeholder="Paste the distributor's WhatsApp reply here, then Reparse…" className="w-full bg-black border border-white/15 rounded p-3 text-sm text-white focus:border-amber-500 outline-none resize-y" />
            <button onClick={reparse} disabled={busy} className="mt-3 px-4 py-2 bg-white/10 hover:bg-white/20 rounded text-sm font-bold disabled:opacity-50">Reparse</button>
          </div>

          {/* Parsed lines */}
          <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-4">
            <h3 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-3">Parsed lines</h3>
            {lines.length === 0 && <p className="text-sm text-gray-500">No parsed lines yet — paste the reply and Reparse.</p>}
            <div className="space-y-3">
              {lines.map((l) => (
                <div key={l.lineId} className="bg-black/40 border border-white/5 rounded-lg p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-sm">
                      {l.isSubstitution && <span className="text-[9px] uppercase text-orange-400 font-bold mr-1">subst.</span>}
                      <span className="text-white">{l.brand ? `${l.brand} ` : ""}{l.offered}</span>
                      {l.requested && l.requested !== l.offered && <span className="text-gray-500"> (for {l.requested})</span>}
                      <div className="text-xs text-gray-400">{l.price != null ? inr(l.price) : <span className="text-amber-400">no price</span>}{!l.brand && <span className="text-orange-400"> · no brand</span>}</div>
                    </div>
                    {l.resolution && <FaCheckCircle className="text-green-400 shrink-0" title="Resolved" />}
                  </div>

                  {l.resolution ? (
                    <div className="mt-2 text-xs flex items-center gap-2 flex-wrap">
                      <span className="text-green-400">{l.resolution.kind === "manual" ? "One-time" : "Product"}: {l.resolution.name} · cost {inr(l.resolution.cost)}</span>
                      <button onClick={() => editCost(l)} className="text-amber-400 hover:underline">edit cost</button>
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {l.matchState?.kind === "alias" && l.matchState.product && (
                        <button onClick={() => resolve(l.lineId, { action: "map", productId: l.matchState.product.id })} className="text-xs bg-green-500/15 text-green-400 border border-green-500/30 px-2 py-1 rounded">Alias → {l.matchState.product.breadcrumb_name || l.matchState.product.name}</button>
                      )}
                      {l.matchState?.kind === "suggestion" && (l.matchState.candidates || []).map((c: any) => (
                        <button key={c.id} onClick={() => resolve(l.lineId, { action: "map", productId: c.id })} className="text-xs bg-white/5 hover:bg-cyan-500/20 border border-white/15 px-2 py-1 rounded">Map → {c.name}{c.in_stock ? "" : " (OOS)"}</button>
                      ))}
                      {l.matchState?.kind === "none" && <span className="text-[11px] text-gray-500 flex items-center gap-1"><FaExclamationTriangle size={10} className="text-amber-400" /> no catalogue match</span>}
                      <button onClick={() => draftProduct(l)} className="text-xs text-cyan-400 hover:underline">+ draft product</button>
                      <button onClick={() => markManual(l)} className="text-xs text-gray-300 hover:underline">one-time</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
