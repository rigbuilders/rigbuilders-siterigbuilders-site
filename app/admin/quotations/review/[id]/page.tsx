"use client";

import Navbar from "@/components/Navbar";
import { useEffect, useState, useCallback } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter, useParams } from "next/navigation";
import { toast } from "sonner";
import { FaFileInvoiceDollar, FaCheck, FaPaperPlane, FaUndo } from "react-icons/fa";

const inr = (n: any) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

const PIPE: Record<string, { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "bg-amber-500/15 text-amber-400 border-amber-500/30" },
  awaiting_approval: { label: "Awaiting approval", cls: "bg-blue-500/15 text-blue-400 border-blue-500/30" },
  changes_requested: { label: "Changes requested", cls: "bg-purple-500/15 text-purple-400 border-purple-500/30" },
  approved: { label: "Approved", cls: "bg-green-500/15 text-green-400 border-green-500/30" },
  sent: { label: "Sent", cls: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30" },
};

export default function QuotationReviewPage() {
  const router = useRouter();
  const params = useParams();
  const id = String(params?.id || "");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState<any>(null);

  const authToken = async () => (await supabase.auth.getSession()).data.session?.access_token || null;

  const load = useCallback(async () => {
    const token = await authToken();
    const res = await fetch(`/api/admin/quotations?id=${id}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await res.json().catch(() => ({}));
    if (res.ok) setQ(j.quotation);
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

  const patch = async (fields: any) => {
    setBusy(true);
    try {
      const token = await authToken();
      const res = await fetch("/api/admin/quotations", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ id, ...fields }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Save failed");
      await load();
    } catch (e: any) { toast.error(e.message); }
    setBusy(false);
  };
  const action = async (verb: string, body?: any) => {
    setBusy(true);
    try {
      const token = await authToken();
      const res = await fetch(`/api/admin/quotations/${id}/${verb}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Action failed");
      toast.success(verb === "send" ? `Sent — ${j.delivery}` : verb === "approve" ? "Approved" : "Changes requested");
      await load();
    } catch (e: any) { toast.error(e.message); }
    setBusy(false);
  };

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Loading…</div>;
  if (!q) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-gray-400">Not found.</div>;

  const cats = q.data?.cats || [];
  const meta = PIPE[q.pipeline_status] || { label: q.pipeline_status, cls: "bg-white/5 text-gray-300 border-white/15" };
  const inp = "bg-black border border-white/15 rounded px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none";

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-24">
      <Navbar />
      <div className="pt-28 px-6 max-w-4xl mx-auto">
        <div className="flex flex-wrap items-center gap-4 mb-6 border-b border-white/10 pb-6">
          <div className="w-14 h-14 rounded-2xl bg-cyan-500 flex items-center justify-center text-2xl text-black"><FaFileInvoiceDollar /></div>
          <div>
            <h1 className="font-orbitron text-2xl font-bold">{q.quotation_no || "Draft quotation"}</h1>
            <p className="text-gray-400 text-sm">{q.title}</p>
          </div>
          <span className={`ml-auto text-[10px] uppercase font-bold px-2.5 py-1 rounded border ${meta.cls}`}>{meta.label}</span>
        </div>

        {q.data?.changeNotes && q.pipeline_status === "changes_requested" && (
          <div className="bg-purple-500/10 border border-purple-500/30 rounded-xl p-4 mb-5 text-sm text-purple-200">
            <span className="font-bold">Changes requested:</span> {q.data.changeNotes}
          </div>
        )}

        {/* Lines */}
        <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-5 mb-5">
          <h3 className="text-[11px] uppercase tracking-wider text-gray-400 font-bold mb-3">Lines</h3>
          <table className="w-full text-sm">
            <thead><tr className="text-[10px] uppercase text-gray-500 text-left"><th className="py-1">Item</th><th>Cost</th><th className="text-right">Selling price</th></tr></thead>
            <tbody>
              {cats.flatMap((c: any) => (c.parts || []).map((p: any, i: number) => (
                <tr key={`${c.dbCat}-${i}`} className="border-t border-white/5">
                  <td className="py-2"><span className="text-gray-500 text-xs uppercase mr-2">{c.label || c.dbCat}</span>{p.name}{p.manual ? <span className="text-[9px] text-amber-400 ml-1">one-time</span> : null}</td>
                  <td className="text-gray-400">{p.cost != null ? inr(p.cost) : "—"}</td>
                  <td className="text-right tabular-nums">{inr(p.price)}</td>
                </tr>
              )))}
            </tbody>
          </table>
          <div className="flex justify-between items-center border-t-2 border-white/15 mt-3 pt-3 font-orbitron font-bold">
            <span>Total</span><span className="text-cyan-400">{inr(q.total)}</span>
          </div>
          <p className="text-[11px] text-gray-500 mt-2">Line-level edits (add/remove parts, change a cost): use the builder. This screen reviews pricing mode, GST, delivery and delivery sign-off before approval.</p>
        </div>

        {/* Pipeline fields */}
        <div className="bg-[#1A1A1A] border border-white/10 rounded-xl p-5 mb-5 grid md:grid-cols-2 gap-4">
          <div>
            <label className="text-[10px] uppercase tracking-wider text-gray-400">Pricing mode</label>
            <select className={`${inp} w-full mt-1`} value={q.pricing_mode || "percent_only"} onChange={(e) => patch({ pricing_mode: e.target.value })} disabled={busy || q.pipeline_status === "sent"}>
              <option value="percent_only">Percent only (assembled build)</option>
              <option value="include_base">Include base (parts shipped separately)</option>
            </select>
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-gray-400">GST location</label>
            <select className={`${inp} w-full mt-1`} value={q.gst_location || "outside"} onChange={(e) => patch({ gst_location: e.target.value })} disabled={busy || q.pipeline_status === "sent"}>
              <option value="punjab">Punjab (CGST + SGST)</option>
              <option value="outside">Outside Punjab (IGST)</option>
            </select>
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-gray-400">Delivery amount (₹)</label>
            <input type="number" min="0" className={`${inp} w-full mt-1`} defaultValue={q.delivery_amount ?? q.delivery ?? 0} onBlur={(e) => patch({ delivery_amount: Number(e.target.value), delivery: Number(e.target.value) })} disabled={busy || q.pipeline_status === "sent"} />
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-gray-400">Valid until</label>
            <input type="date" className={`${inp} w-full mt-1`} defaultValue={q.valid_until || ""} onBlur={(e) => patch({ valid_until: e.target.value || null })} disabled={busy || q.pipeline_status === "sent"} />
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer md:col-span-2">
            <input type="checkbox" className="accent-cyan-400 w-4 h-4" checked={!!q.delivery_confirmed} onChange={(e) => patch({ delivery_confirmed: e.target.checked })} disabled={busy || q.pipeline_status === "sent"} />
            Delivery charge confirmed {q.pricing_mode === "percent_only" && <span className="text-amber-400 text-xs">(required to send a build quote)</span>}
          </label>
        </div>

        {/* Actions */}
        {q.pipeline_status !== "sent" && (
          <div className="flex flex-wrap gap-3">
            {q.pipeline_status !== "approved" && (
              <button onClick={() => action("approve")} disabled={busy} className="px-5 py-3 bg-green-500 text-black rounded-lg font-bold hover:bg-green-400 disabled:opacity-50 flex items-center gap-2"><FaCheck /> Approve</button>
            )}
            {q.pipeline_status === "approved" && (
              <button onClick={() => { if (confirm("Send this quotation to the customer now?")) action("send"); }} disabled={busy} className="px-5 py-3 bg-cyan-500 text-black rounded-lg font-bold hover:bg-cyan-400 disabled:opacity-50 flex items-center gap-2"><FaPaperPlane /> Send to customer</button>
            )}
            <button onClick={() => { const n = prompt("What needs changing?"); if (n) action("request-changes", { notes: n }); }} disabled={busy} className="px-5 py-3 border border-white/15 text-gray-300 rounded-lg font-bold hover:bg-white/5 disabled:opacity-50 flex items-center gap-2"><FaUndo /> Request changes</button>
          </div>
        )}
        {q.pipeline_status === "sent" && <div className="text-cyan-400 font-bold flex items-center gap-2"><FaPaperPlane /> Sent {q.sent_at ? new Date(q.sent_at).toLocaleString("en-IN") : ""} via {q.sent_channel}</div>}
      </div>
    </div>
  );
}
