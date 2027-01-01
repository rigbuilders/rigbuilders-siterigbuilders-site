"use client";

import Navbar from "@/components/Navbar";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useRouter } from "next/navigation";
import {
  FaBox, FaClipboardList, FaPlusCircle, FaShoppingCart, FaTools,
  FaFileInvoice, FaChartPie, FaPenNib, FaTags, FaShieldAlt, FaArrowRight,
  FaComments, FaLayerGroup, FaTruck, FaKey, FaImages, FaHandshake,
  FaFileInvoiceDollar, FaUsers, FaQuestionCircle, FaSearch, FaStream, FaInbox
} from "react-icons/fa";

type Item = { title: string; href: string; icon: React.ReactNode; desc: string };
type Section = { category: string; accent: string; items: Item[] };

export default function AdminDashboard() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<"super_admin" | "data_entry" | "">("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const superAdminEmail = "rigbuilders123@gmail.com";
      const freelancerEmail = "freelancer@gmail.com";
      if (!user) { router.push("/"); return; }
      if (user.email === superAdminEmail) setUserRole("super_admin");
      else if (user.email === freelancerEmail) setUserRole("data_entry");
      else { router.push("/"); return; }
      setLoading(false);
    };
    init();
  }, [router]);

  // accent = tailwind color token used for the icon tile + hover border.
  const sections: Section[] = [
    {
      category: "Order fulfilment",
      accent: "purple",
      items: [
        { title: "Fulfilment Pipeline", href: "/admin/ops/pipeline", icon: <FaStream />, desc: "Run every stage from one page — receive, build, ship." },
        { title: "Manual Entry", href: "/admin/ops/create", icon: <FaPlusCircle />, desc: "Create offline, Amazon or one-time orders." },
        { title: "Orders Overview", href: "/admin/ops/orders", icon: <FaClipboardList />, desc: "Every order at a glance — status, payment, built first." },
        { title: "Procurement", href: "/admin/ops/procurement", icon: <FaShoppingCart />, desc: "Buy parts, log costs, receive stock." },
        { title: "Build Station", href: "/admin/ops/builds", icon: <FaTools />, desc: "Assembly queue, QC checklist, packing." },
        { title: "Shipping · Carrier Booking", href: "/admin/ops/shipping", icon: <FaTruck />, desc: "Book Delhivery or Blue Dart with COD — runs before Docs & Dispatch." },
        { title: "Docs & Dispatch", href: "/admin/ops/documents", icon: <FaFileInvoice />, desc: "Invoices, thank-you notes, mark shipped." },
        { title: "Shipping Hub", href: "/admin/shipping", icon: <FaTruck />, desc: "Blue Dart shipments and pickup addresses." },
        { title: "Master Order List", href: "/admin/orders", icon: <FaClipboardList />, desc: "Full archive — edit or delete any order." },
        { title: "Activation Keys", href: "/admin/ops/activations", icon: <FaKey />, desc: "Mint standalone Aegis licence keys." },
      ],
    },
    {
      category: "Sales & customers",
      accent: "emerald",
      items: [
        { title: "Quotation Builder", href: "/admin/quotations", icon: <FaFileInvoiceDollar />, desc: "Build, save and send customer quotations." },
        { title: "Sourcing Inbox", href: "/admin/sourcing", icon: <FaInbox />, desc: "Distributor requests, SLA countdown, parse & review replies into quotations." },
        { title: "Customers", href: "/admin/customers", icon: <FaUsers />, desc: "View, edit and manage customer records." },
        { title: "Distributors", href: "/admin/distributors", icon: <FaHandshake />, desc: "Supplier accounts and cost-price audits." },
        { title: "Financial Overview", href: "/admin/ops/finance", icon: <FaChartPie />, desc: "Revenue vs cost P&L and CA exports." },
      ],
    },
    {
      category: "Catalog",
      accent: "cyan",
      items: [
        { title: "Product Inventory", href: "/admin/products", icon: <FaBox />, desc: "Add or edit products, prices and stock." },
        { title: "Category Builder", href: "/admin/categories", icon: <FaLayerGroup />, desc: "Storefront categories, hub cards and images." },
      ],
    },
    {
      category: "Conversations",
      accent: "amber",
      items: [
        { title: "Chatbot Inbox", href: "/admin/chatbot", icon: <FaComments />, desc: "Live WhatsApp / Instagram / Messenger chats." },
        { title: "Build Questions", href: "/admin/chatbot/questions", icon: <FaQuestionCircle />, desc: "Configure the chatbot's build questionnaire." },
      ],
    },
    {
      category: "Marketing & content",
      accent: "pink",
      items: [
        { title: "Blog Editor", href: "/admin/blog", icon: <FaPenNib />, desc: "Write posts, guides and manage comments." },
        { title: "Coupon Manager", href: "/admin/coupons", icon: <FaTags />, desc: "Discount codes and affiliate tracking." },
        { title: "Hero & Banners", href: "/admin/hero", icon: <FaImages />, desc: "Homepage hero slides and page banners." },
      ],
    },
  ];

  const ACCENT: Record<string, { tile: string; hover: string; text: string }> = {
    purple: { tile: "bg-brand-purple/15 text-brand-purple", hover: "hover:border-brand-purple/60", text: "group-hover:text-brand-purple" },
    emerald: { tile: "bg-emerald-400/15 text-emerald-400", hover: "hover:border-emerald-400/60", text: "group-hover:text-emerald-400" },
    cyan: { tile: "bg-cyan-400/15 text-cyan-400", hover: "hover:border-cyan-400/60", text: "group-hover:text-cyan-400" },
    amber: { tile: "bg-amber-400/15 text-amber-400", hover: "hover:border-amber-400/60", text: "group-hover:text-amber-400" },
    pink: { tile: "bg-pink-400/15 text-pink-400", hover: "hover:border-pink-400/60", text: "group-hover:text-pink-400" },
  };

  // Role filter: freelancers only see Product Inventory.
  const roleScoped = useMemo(() => {
    if (userRole === "super_admin") return sections;
    if (userRole === "data_entry") {
      return sections
        .map((s) => ({ ...s, items: s.items.filter((i) => i.title === "Product Inventory") }))
        .filter((s) => s.items.length > 0);
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userRole]);

  // Live search across titles + descriptions.
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return roleScoped;
    return roleScoped
      .map((s) => ({ ...s, items: s.items.filter((i) => (i.title + " " + i.desc).toLowerCase().includes(q)) }))
      .filter((s) => s.items.length > 0);
  }, [roleScoped, query]);

  if (loading) return <div className="min-h-screen bg-[#121212] flex items-center justify-center text-white font-orbitron animate-pulse">Initializing Control Panel...</div>;

  const totalShown = visible.reduce((n, s) => n + s.items.length, 0);

  return (
    <div className="min-h-screen bg-[#121212] text-white font-saira pb-20">
      <Navbar />
      <div className="pt-32 px-6 max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center gap-5 mb-10 border-b border-white/10 pb-8">
          <div className="w-16 h-16 rounded-2xl bg-brand-purple flex items-center justify-center text-3xl shrink-0"><FaShieldAlt /></div>
          <div className="min-w-0">
            <h1 className="font-orbitron text-4xl font-bold text-white">COMMAND CENTER</h1>
            <p className="text-brand-silver">Welcome back, Admin. Pick a module, or search to jump straight to it.</p>
          </div>
          <div className="md:ml-auto relative w-full md:w-80">
            <FaSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-brand-silver text-sm" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search modules…"
              className="w-full bg-[#1A1A1A] border border-white/10 rounded-xl pl-11 pr-4 py-3 text-sm text-white focus:border-brand-purple outline-none"
            />
          </div>
        </div>

        {totalShown === 0 ? (
          <div className="text-center py-24 border border-dashed border-white/10 rounded-xl text-brand-silver">
            No modules match “{query}”.
          </div>
        ) : (
          <div className="space-y-11">
            {visible.map((section) => {
              const a = ACCENT[section.accent];
              return (
                <div key={section.category}>
                  <h2 className="font-orbitron text-sm font-bold text-brand-silver mb-5 uppercase tracking-[0.2em] flex items-center gap-4">
                    {section.category}
                    <span className="text-[11px] text-white/30">{section.items.length}</span>
                    <div className="h-px bg-white/10 flex-grow" />
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                    {section.items.map((item) => (
                      <Link
                        key={item.title}
                        href={item.href}
                        className={`group bg-[#1A1A1A] border border-white/10 rounded-xl p-5 flex items-start gap-4 transition-all ${a.hover} hover:bg-white/[0.03]`}
                      >
                        <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shrink-0 ${a.tile}`}>{item.icon}</div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className={`font-orbitron font-bold text-[15px] text-white transition-colors ${a.text}`}>{item.title}</h3>
                            <FaArrowRight className="text-white/20 group-hover:text-white/60 group-hover:translate-x-0.5 transition-all text-xs shrink-0" />
                          </div>
                          <p className="text-xs text-brand-silver leading-relaxed mt-1">{item.desc}</p>
                        </div>
                      </Link>
                    ))}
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
