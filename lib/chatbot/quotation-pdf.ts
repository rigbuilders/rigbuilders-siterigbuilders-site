import React from "react";
import fs from "fs";
import path from "path";
import { Document, Page, View, Text, Image, Font, StyleSheet, renderToBuffer } from "@react-pdf/renderer";

/**
 * Quotation PDF, built to match the clean look of the site's real invoices
 * (app/admin/ops/documents/OrderPDF.tsx) rather than a from-scratch design —
 * same white background, navy/steel palette, Saira font, dark table header,
 * clean divider lines. Uses @react-pdf/renderer (same library OrderPDF.tsx
 * uses) instead of jsPDF for that reason: matching OrderPDF's actual
 * StyleSheet values directly is what keeps this visually consistent with
 * the invoices customers already receive.
 *
 * OrderPDF.tsx itself only ever runs client-side (PDFViewer/PDFDownloadLink
 * in app/admin/ops/documents/page.tsx are browser components), with
 * `Font.register`/`<Image>` using paths relative to the current page's
 * origin — fine in a browser, meaningless in a Node serverless function
 * (there's no "current origin" to resolve against). This file is written to
 * run server-side instead (the WhatsApp quotation flow calls it from the
 * webhook route), so every asset URL below is absolute
 * (https://www.rigbuilders.in/...) rather than relative, and it renders via
 * `renderToBuffer` instead of a browser-only viewer/download component.
 *
 * No JSX here deliberately — this file's extension stays `.ts` (not `.tsx`)
 * to avoid a duplicate-module conflict with any existing `quotation-pdf`
 * file, so the document tree is built with plain `React.createElement`
 * calls, which is all JSX compiles down to anyway.
 */

const e = React.createElement;
const NAVY = "#0b0b0b";
const STEEL = "#2e4a6b";

// ---------------------------------------------------------------------------
// Assets are read from the bundled filesystem, NOT fetched over HTTP.
//
// WHY (real incident, Dec 2026): this module previously registered the fonts and
// the logo with absolute https://www.rigbuilders.in/... URLs, so every quotation
// made three cross-network requests from inside the Vercel function back to our
// own CDN. It rendered fine locally but failed in production — a customer asking
// for two graphics cards received the apology fallback (quotation-flow.ts catch)
// instead of a quote. Downloading your own fonts on every render is fragile by
// construction. The files are traced into the function via
// outputFileTracingIncludes in next.config.ts and read from disk here, once, at
// module load. If any asset is missing we degrade (Helvetica / no logo) rather
// than throw — a plain-looking quote beats no quote.
// ---------------------------------------------------------------------------
const PUBLIC_DIR = path.join(process.cwd(), "public");

function assetPath(rel: string): string | null {
  try {
    const p = path.join(PUBLIC_DIR, rel);
    return fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}
function readAsset(rel: string): Buffer | null {
  try {
    const p = assetPath(rel);
    return p ? fs.readFileSync(p) : null;
  } catch {
    return null;
  }
}

const SAIRA_REGULAR = assetPath("fonts/Saira-Regular.ttf");
const SAIRA_BOLD = assetPath("fonts/Saira-Bold.ttf");
// Logo as a base64 data URI (a plain string src — no network, and no dependence
// on @react-pdf's buffer-source object form across versions).
const logoBuf = readAsset("icons/logo.png");
const LOGO_SRC = logoBuf ? `data:image/png;base64,${logoBuf.toString("base64")}` : null;

// Register Saira from the local TTF paths (the standard server-side @react-pdf
// approach). Fall back to the built-in Helvetica if the files aren't present, so
// a tracing miss produces a plainer PDF instead of a hard failure.
const FONT_FAMILY = SAIRA_REGULAR && SAIRA_BOLD ? "Saira" : "Helvetica";
if (SAIRA_REGULAR && SAIRA_BOLD) {
  Font.register({
    family: "Saira",
    fonts: [
      { src: SAIRA_REGULAR, fontWeight: "normal" },
      { src: SAIRA_BOLD, fontWeight: "bold" },
    ],
  });
} else {
  console.error("[chatbot:quotation-pdf] Saira fonts not found on disk — falling back to Helvetica. Check outputFileTracingIncludes.");
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 34, paddingVertical: 34, fontFamily: FONT_FAMILY, fontSize: 10, color: "#111", lineHeight: 1.4 },

  header: { flexDirection: "row", justifyContent: "space-between", borderBottom: `2px solid ${NAVY}`, paddingBottom: 16, marginBottom: 20 },
  headerLeft: { width: "55%" },
  headerRight: { width: "45%", alignItems: "flex-end" },
  // Explicit width AND height define a fixed box; objectFit: "contain" then
  // guarantees the full logo always fits inside it (letterboxed if needed)
  // instead of being cropped, regardless of the source image's own
  // proportions — objectFit has nothing to fit "into" without both
  // dimensions set, so leaving height unset would make it a no-op.
  logo: { width: 110, height: 40, marginBottom: 10, objectFit: "contain" },
  bizMeta: { fontSize: 8.5, color: "#444", lineHeight: 1.6 },
  bizStrong: { color: "#111" },
  docTitle: { fontSize: 22, fontWeight: "bold", color: STEEL, marginBottom: 20 },
  metaLine: { fontSize: 9, color: "#333", textAlign: "right", marginBottom: 5 },
  metaLabel: { color: "#888" },

  groupHeading: {
    fontSize: 9.5,
    fontWeight: "bold",
    color: STEEL,
    letterSpacing: 0.6,
    marginTop: 14,
    marginBottom: 6,
    borderBottom: "1px solid #dddddd",
    paddingBottom: 4,
  },

  tHead: { flexDirection: "row", backgroundColor: NAVY },
  th: { color: "#fff", fontSize: 7.5, paddingVertical: 6, paddingHorizontal: 4, fontWeight: "bold" },
  tRow: { flexDirection: "row", borderBottom: "1px solid #dddddd" },
  td: { fontSize: 9, paddingVertical: 7, paddingHorizontal: 4 },
  cSr: { width: "8%" },
  cDesc: { width: "72%" },
  cPrice: { width: "20%", textAlign: "right" },

  billTo: { marginTop: 4, marginBottom: 4, flexDirection: "row", justifyContent: "space-between" },
  billBox: { width: "48%" },
  billLabel: { fontSize: 7.5, color: "#888", letterSpacing: 0.6, marginBottom: 3, textTransform: "uppercase" },
  billStrong: { fontSize: 10, color: "#111", fontWeight: "bold", marginBottom: 2 },
  billMeta: { fontSize: 8.5, color: "#444", lineHeight: 1.5 },

  totals: { width: 260, alignSelf: "flex-end", marginTop: 18 },
  tRowSum: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 3 },
  tSumLabel: { fontSize: 9, color: "#555" },
  tSumVal: { fontSize: 9, color: "#222" },
  tGrand: { flexDirection: "row", justifyContent: "space-between", borderTop: `2px solid ${NAVY}`, marginTop: 6, paddingTop: 8 },
  tGrandLabel: { fontSize: 12, fontWeight: "bold", color: NAVY },
  tGrandVal: { fontSize: 12, fontWeight: "bold", color: STEEL },

  note: { fontSize: 8.5, color: "#666", marginTop: 18, borderTop: "1px solid #eeeeee", paddingTop: 10, lineHeight: 1.5 },

  foot: { borderTop: "1px solid #cccccc", paddingTop: 14, marginTop: 22 },
  footH: { fontSize: 8, color: "#888", letterSpacing: 0.6, marginBottom: 4 },
  footMeta: { fontSize: 9, lineHeight: 1.6, color: "#333" },
  footNote: { fontSize: 8, color: "#888", marginTop: 16, textAlign: "center" },
});

export interface QuotationItem {
  name: string;
  price: number;
  // Catalog category (e.g. "gpu", "cpu", "ram") — items are grouped under a
  // heading per category, matching how a customer actually thinks about a
  // build ("here's your GPU, here's your CPU...") rather than a flat list.
  category?: string | null;
}

export interface QuotationOptions {
  customerName?: string;
  // Richer fields used by the customer-dashboard download. All optional so the
  // existing WhatsApp flow (just customerName) keeps working unchanged.
  quotationNo?: string;
  buildName?: string;
  customerEmail?: string;
  customerPhone?: string;
  customerAddress?: string;
  validUntil?: string;      // ISO date
  quoteDate?: string;       // ISO date shown as the quotation date (defaults to today)
  delivery?: number;        // ₹ delivery charges (used only when there's no deliveryNote)
  deliveryNote?: string;    // text shown on the Delivery line instead of an amount ("Included", "Quoted after delivery mode is confirmed")
  gst?: {
    show: boolean;
    location: "punjab" | "outside";
    inclusive: boolean;     // are the line prices already GST-inclusive?
  };
}

// Maps a quotation's delivery mode to the PDF options. "included" / "tbd" show a
// text note on the Delivery line and add nothing to the total; "charge" (or any
// legacy row with no mode) uses the numeric amount.
export function deliveryOpts(mode: string | undefined | null, delivery: any): { delivery?: number; deliveryNote?: string } {
  const m = mode || (Number(delivery) > 0 ? "charge" : "included");
  if (m === "included") return { delivery: 0, deliveryNote: "Included" };
  if (m === "tbd") return { delivery: 0, deliveryNote: "Quoted after delivery mode is confirmed" };
  return { delivery: Number(delivery) || 0 };
}

const money = (n: number) => `Rs. ${Math.round(n).toLocaleString("en-IN")}`;
const money2 = (n: number) => `Rs. ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d?: string) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "");

// Maps a raw category value to the display heading shown above its group.
// Falls back to the category string itself, uppercased, for anything not
// in this list rather than dropping it.
const CATEGORY_LABELS: Record<string, string> = {
  cpu: "PROCESSOR",
  processor: "PROCESSOR",
  gpu: "GRAPHICS CARD",
  graphics_card: "GRAPHICS CARD",
  "graphics-card": "GRAPHICS CARD",
  motherboard: "MOTHERBOARD",
  ram: "MEMORY",
  memory: "MEMORY",
  storage: "STORAGE",
  ssd: "STORAGE",
  hdd: "STORAGE",
  cooler: "COOLING",
  cooling: "COOLING",
  psu: "POWER SUPPLY",
  power_supply: "POWER SUPPLY",
  "power-supply": "POWER SUPPLY",
  cabinet: "CABINET",
  case: "CABINET",
  monitor: "MONITOR",
  keyboard: "PERIPHERALS",
  mouse: "PERIPHERALS",
  headset: "PERIPHERALS",
};

// Preferred category ordering — matches how a build is conventionally
// described (CPU first, then GPU, then supporting parts). Anything not
// listed (including uncategorized items) is grouped under "OTHER" and
// placed last, in first-appearance order.
const CATEGORY_ORDER = [
  "cpu", "processor", "gpu", "graphics_card", "graphics-card", "motherboard",
  "ram", "memory", "storage", "ssd", "hdd", "cooler", "cooling", "psu",
  "power_supply", "power-supply", "cabinet", "case", "monitor", "keyboard",
  "mouse", "headset",
];

function categoryLabel(category: string | null | undefined): string {
  if (!category || !category.trim()) return "OTHER";
  const key = category.trim().toLowerCase();
  return CATEGORY_LABELS[key] || category.trim().toUpperCase();
}

interface QuotationGroup {
  label: string;
  items: QuotationItem[];
}

function groupByCategory(items: QuotationItem[]): QuotationGroup[] {
  const buckets = new Map<string, QuotationItem[]>();
  for (const item of items) {
    const label = categoryLabel(item.category);
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label)!.push(item);
  }

  const preferredLabels: string[] = [];
  const seen = new Set<string>();
  for (const category of CATEGORY_ORDER) {
    const label = categoryLabel(category);
    if (!seen.has(label)) {
      seen.add(label);
      preferredLabels.push(label);
    }
  }

  const groups: QuotationGroup[] = [];
  for (const label of preferredLabels) {
    if (buckets.has(label)) {
      groups.push({ label, items: buckets.get(label)! });
      buckets.delete(label);
    }
  }
  for (const [label, its] of buckets) {
    groups.push({ label, items: its });
  }
  return groups;
}

function buildDocument(items: QuotationItem[], options: QuotationOptions) {
  const groups = groupByCategory(items);
  const faceTotal = items.reduce((sum, item) => sum + item.price, 0);
  const dateLine = options.quoteDate ? fmtDate(options.quoteDate) : new Date().toLocaleDateString("en-IN");

  // GST math — mirrors the admin builder. `lineTotalAllIn` is the GST-inclusive
  // goods value; `taxable` backs the 18% out of it.
  const gst = options.gst;
  const delivery = Number(options.delivery) || 0;
  const lineTotalAllIn = gst?.inclusive ? faceTotal : faceTotal * 1.18;
  const taxable = lineTotalAllIn / 1.18;
  const gstAmount = lineTotalAllIn - taxable;
  const gstHalf = gstAmount / 2;
  const goodsTotal = gst?.show ? lineTotalAllIn : faceTotal;
  const grandTotal = goodsTotal + delivery;
  let runningIndex = 0;

  const groupNodes = groups.map((group, gi) => {
    const rows = group.items.map((item) => {
      runningIndex += 1;
      return e(
        View,
        { key: `row-${runningIndex}`, style: styles.tRow },
        e(Text, { key: "sr", style: [styles.td, styles.cSr] }, String(runningIndex)),
        e(Text, { key: "desc", style: [styles.td, styles.cDesc] }, item.name),
        e(Text, { key: "price", style: [styles.td, styles.cPrice] }, `Rs. ${item.price.toLocaleString("en-IN")}`)
      );
    });
    return e(
      View,
      { key: `group-${gi}` },
      e(Text, { key: "heading", style: styles.groupHeading }, group.label),
      ...rows
    );
  });

  const headerRight = [
    e(Text, { key: "title", style: styles.docTitle }, "QUOTATION"),
    options.quotationNo
      ? e(Text, { key: "no", style: styles.metaLine }, e(Text, { style: styles.metaLabel }, "No: "), options.quotationNo)
      : null,
    e(Text, { key: "date", style: styles.metaLine }, e(Text, { style: styles.metaLabel }, "Date: "), dateLine),
    options.validUntil
      ? e(Text, { key: "valid", style: styles.metaLine }, e(Text, { style: styles.metaLabel }, "Valid until: "), fmtDate(options.validUntil))
      : null,
    e(Text, { key: "count", style: styles.metaLine }, e(Text, { style: styles.metaLabel }, "Items: "), String(items.length)),
  ].filter(Boolean);

  // Optional "billed to" block — only the fields actually provided are shown
  // (respecting the admin's per-field visibility toggles upstream).
  const hasBillTo = options.customerName || options.customerAddress || options.customerPhone || options.customerEmail;
  const billToNode = hasBillTo
    ? e(
        View,
        { style: styles.billTo },
        e(
          View,
          { style: styles.billBox },
          e(Text, { style: styles.billLabel }, "Prepared for"),
          options.customerName ? e(Text, { style: styles.billStrong }, options.customerName) : null,
          options.customerAddress ? e(Text, { style: styles.billMeta }, options.customerAddress) : null,
          options.customerPhone ? e(Text, { style: styles.billMeta }, `Phone: ${options.customerPhone}`) : null,
          options.customerEmail ? e(Text, { style: styles.billMeta }, options.customerEmail) : null
        ),
        options.buildName
          ? e(
              View,
              { style: [styles.billBox, { alignItems: "flex-end" }] },
              e(Text, { style: styles.billLabel }, "Build"),
              e(Text, { style: styles.billStrong }, options.buildName)
            )
          : null
      )
    : null;

  // Totals rows — GST breakdown when requested, else a plain subtotal.
  const sumRow = (label: string, value: string, key: string) =>
    e(View, { key, style: styles.tRowSum }, e(Text, { style: styles.tSumLabel }, label), e(Text, { style: styles.tSumVal }, value));
  // ReturnType<typeof sumRow> rather than any[]: these are React elements from
  // e(), and spelling the type out keeps eslint's no-explicit-any happy
  // without pulling @react-pdf's element types in here.
  const totalRows: ReturnType<typeof sumRow>[] = [];
  if (gst?.show) {
    totalRows.push(sumRow("Taxable value", money2(taxable), "tax"));
    if (gst.location === "punjab") {
      totalRows.push(sumRow("CGST @ 9%", money2(gstHalf), "cgst"));
      totalRows.push(sumRow("SGST @ 9%", money2(gstHalf), "sgst"));
    } else {
      totalRows.push(sumRow("IGST @ 18%", money2(gstAmount), "igst"));
    }
  } else {
    totalRows.push(sumRow("Subtotal", money(faceTotal), "sub"));
  }
  if (options.deliveryNote) totalRows.push(sumRow("Delivery (insured)", options.deliveryNote, "del"));
  else if (delivery > 0) totalRows.push(sumRow("Delivery (insured)", money2(delivery), "del"));

  return e(
    Document,
    {},
    e(
      Page,
      { size: "A4", style: styles.page },
      // Header
      e(
        View,
        { style: styles.header },
        e(
          View,
          { style: styles.headerLeft },
          LOGO_SRC ? e(Image, { style: styles.logo, src: LOGO_SRC }) : null,
          e(Text, { style: styles.bizMeta }, "MCB Z2 12267, Sahibzada Jujhar Singh Nagar,"),
          e(Text, { style: styles.bizMeta }, "Street No. 3A, Bathinda, Punjab, India - 151001"),
          e(Text, { style: styles.bizMeta }, e(Text, { style: styles.bizStrong }, "Phone: "), "+91 7707801014"),
          e(Text, { style: styles.bizMeta }, e(Text, { style: styles.bizStrong }, "Email: "), "info@rigbuilders.in"),
          e(Text, { style: styles.bizMeta }, e(Text, { style: styles.bizStrong }, "Web: "), "www.rigbuilders.in")
        ),
        e(View, { style: styles.headerRight }, ...headerRight)
      ),
      // Billed-to
      billToNode,
      // Table header
      e(
        View,
        { style: styles.tHead },
        e(Text, { key: "th-sr", style: [styles.th, styles.cSr] }, "#"),
        e(Text, { key: "th-desc", style: [styles.th, styles.cDesc] }, "DESCRIPTION"),
        e(Text, { key: "th-price", style: [styles.th, styles.cPrice] }, "PRICE")
      ),
      // Grouped line items
      ...groupNodes,
      // Totals (GST breakdown + delivery + grand total)
      e(
        View,
        { style: styles.totals },
        ...totalRows,
        e(
          View,
          { style: styles.tGrand },
          e(Text, { key: "tl", style: styles.tGrandLabel }, "Final Amount"),
          e(Text, { key: "tv", style: styles.tGrandVal }, money2(grandTotal))
        )
      ),
      // Note
      e(
        Text,
        { style: styles.note },
        gst?.show
          ? "This quotation includes GST at 18% as shown above. Prices are subject to stock availability."
          : "This is an estimated quotation, not a tax invoice. Prices are subject to stock availability and may vary slightly at checkout once applicable taxes and shipping are added."
      ),
      // Footer — no repeated contact block here; that already lives once in
      // the header alongside the full address.
      e(View, { style: styles.foot }, e(Text, { style: styles.footNote }, "Thank you for considering Rig Builders.")),
    )
  );
}

/**
 * Builds a branded quotation PDF and returns it as a Buffer — callers
 * (the WhatsApp quotation flow) upload that to public storage and send it
 * as a document via the existing sendMedia() path on each channel adapter.
 */
export async function generateQuotationPDF(items: QuotationItem[], options: QuotationOptions = {}): Promise<Buffer> {
  const document = buildDocument(items, options);
  return renderToBuffer(document as never);
}
