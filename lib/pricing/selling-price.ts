// The ONE client-side copy of the selling-price rule.
//
// WHY this exists: there used to be two hand-written `computeSp` replicas
// (app/admin/quotations/page.tsx, app/admin/ops/create/page.tsx) that could
// drift from each other and from the SQL — "three implementations of one
// pricing rule is how a screen ends up quoting a number the PDF disagrees with"
// (blueprint §2.3). This is now the single client copy, and it mirrors
// security/pricing_functions.sql EXACTLY (49/99 ceil). The server-authoritative
// path is POST /api/admin/pricing/preview, which calls the SQL function via rpc;
// use that wherever a round-trip is acceptable. Keep this and the SQL in lockstep
// (scripts/pricing-rounding-test.ts pins the rounding).
//
// Rounding is 49/99 ONLY, ceil-first (the old 149 tier is gone — see §5.1):
//   r = ceil(raw); base = floor(r/100)*100; SP = r<=base+49 ? base+49 : base+99

export type MarginRules = Record<string, { pct: number | null; floor: number }>;

/**
 * markup = max(pct*cost, floor); SP = round_49_99(cost + markup).
 * `includeFloor` false forces the floor to 0 ("percent only" — an assembled
 * build, where per-item delivery (min_margin) would charge for shipping that
 * never happens; §5.2). `rules`/`defaultPct` come from /api/admin/pricing-config.
 */
export function computeSellingPrice(
  cost: number | string,
  category: string,
  includeFloor: boolean,
  rules: MarginRules,
  defaultPct: number
): number {
  const c = Number(cost) || 0;
  if (c <= 0) return 0;
  const rule = rules[category];
  const pct = rule && rule.pct != null ? rule.pct : defaultPct;
  const floor = includeFloor ? (rule ? rule.floor : 0) : 0;
  const raw = c + Math.max(pct * c, floor);
  const r = Math.ceil(raw);
  const base = Math.floor(r / 100) * 100;
  return r <= base + 49 ? base + 49 : base + 99;
}
