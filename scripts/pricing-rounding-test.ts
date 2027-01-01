/**
 * Pins the shared client selling-price rule (lib/pricing/selling-price.ts) to the
 * SQL compute_selling_price (security/pricing_functions.sql). If these drift, a
 * screen quotes a number the PDF/trigger disagrees with — the exact failure
 * blueprint §2.3 exists to prevent.
 *
 *   npx tsx scripts/pricing-rounding-test.ts
 *
 * Rule: markup = max(pct*cost, floor); r = ceil(cost+markup);
 *       base = floor(r/100)*100; SP = r<=base+49 ? base+49 : base+99.
 */
import { computeSellingPrice, type MarginRules } from "../lib/pricing/selling-price";

const rules: MarginRules = {
  gpu: { pct: 0.05, floor: 1500 },
  cpu: { pct: 0.1, floor: 0 },
  ram: { pct: null, floor: 300 }, // pct null -> falls back to defaultPct
};
const DEFAULT_PCT = 0.05;

interface Case { cost: number; category: string; includeFloor: boolean; expect: number; note: string }
const CASES: Case[] = [
  { cost: 10000, category: "gpu", includeFloor: true, expect: 11549, note: "floor 1500 beats 5% -> 11500 -> 11549 (worked example)" },
  { cost: 10000, category: "gpu", includeFloor: false, expect: 10549, note: "percent only: floor ignored -> 10500 -> 10549" },
  { cost: 10001, category: "gpu", includeFloor: false, expect: 10549, note: "fractional raw (500.05) ceils -> no 149 tier needed" },
  { cost: 20000, category: "cpu", includeFloor: false, expect: 22049, note: "10% -> raw 22000 = base -> base+49 covers it" },
  { cost: 20060, category: "cpu", includeFloor: false, expect: 22099, note: "10% -> raw 22066 > base+49 -> base+99" },
  { cost: 5000, category: "ram", includeFloor: true, expect: 5349, note: "pct null -> default 5% (250) < floor 300 -> 5300 -> 5349" },
  { cost: 0, category: "gpu", includeFloor: true, expect: 0, note: "no cost -> 0" },
];

let fail = 0;
console.log("\nSelling-price rounding — 49/99 ceil\n" + "─".repeat(72));
for (const c of CASES) {
  const got = computeSellingPrice(c.cost, c.category, c.includeFloor, rules, DEFAULT_PCT);
  const ok = got === c.expect;
  if (!ok) fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ₹${c.cost} ${c.category} ${c.includeFloor ? "+floor" : "pct-only"} → ${got} (expect ${c.expect})`);
  if (!ok) console.log(`     ↳ ${c.note}`);
}
console.log("─".repeat(72));
console.log(fail === 0 ? "All rounding cases pass.\n" : `${fail} FAILED.\n`);
process.exit(fail === 0 ? 0 : 1);
