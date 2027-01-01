// lib/id-generator.ts
import { SupabaseClient } from "@supabase/supabase-js";

// Rig Builders operates in India (IST = UTC+5:30). These IDs MUST carry the
// Indian business-day year, not the server's UTC year. Using new Date()
// .getFullYear() on a UTC server meant an order placed just after midnight IST
// on Jan 1 (still Dec 31 in UTC) was stamped with the PREVIOUS year — e.g. a
// 2027 order getting RB-CS-26-016. Deriving the year in Asia/Kolkata fixes this
// and keeps the ID year in step with the IST-rendered invoice date.
const IST_TZ = "Asia/Kolkata";
function istYear(): { yyyy: string; yy: string } {
  // en-GB + numeric year is locale-stable; the timeZone is what matters.
  const yyyy = new Intl.DateTimeFormat("en-GB", { timeZone: IST_TZ, year: "numeric" }).format(new Date());
  return { yyyy, yy: yyyy.slice(-2) };
}

// Atomically get the next value for a named counter.
// Requires the increment_counter() SQL function (see security/atomic_counters.sql).
// Falls back to a timestamp-based suffix only if the RPC is unavailable, so an
// order is never blocked — but with the RPC in place, values are collision-free.
async function nextCounter(supabase: SupabaseClient, counterName: string): Promise<string> {
  // Calls the atomic counter function from security/atomic_counters.sql.
  // NOTE: a pre-existing increment_counter(row_name text) in the DB has a
  // DIFFERENT parameter name, so calling increment_counter with { counter_name }
  // silently failed (PostgREST matches args by name) and fell through to the
  // X#### fallback below — which is why order/invoice IDs were random.
  const { data, error } = await supabase.rpc("next_counter_value", {
    counter_name: counterName,
  });

  if (error || data === null || data === undefined) {
    console.error(`Counter '${counterName}' RPC failed:`, error?.message);
    // Non-sequential fallback (still unique-ish) so checkout never hard-fails.
    return `X${Date.now().toString().slice(-4)}`;
  }

  return String(data).padStart(3, "0");
}

/**
 * Next Order ID: RB-{TYPE}-{YY}-{XXX}  e.g. RB-PB-26-001
 */
export const generateOrderId = async (
  supabase: SupabaseClient,
  type: "PB" | "CB" | "CS"
) => {
  const counterName = `rb_${type.toLowerCase()}`;
  const { yy } = istYear();
  const seq = await nextCounter(supabase, counterName);
  return `RB-${type}-${yy}-${seq}`;
};

/**
 * Next Quotation Number: RB-QO-{YYYY}-{XXX}  e.g. RB-QO-2026-001
 *
 * Uses the full 4-digit year (per spec) and the shared atomic `counters` table
 * via the `rb_qo` counter, so numbers are sequential and collision-free. Assigned
 * only when a quotation is finalized (status → final/"quoted"), then kept stable.
 */
export const generateQuotationNo = async (supabase: SupabaseClient) => {
  const { yyyy } = istYear();
  const seq = await nextCounter(supabase, "rb_qo");
  return `RB-QO-${yyyy}-${seq}`;
};

/**
 * Next Invoice Number: INV-RB-{YY}-{XXX}  e.g. INV-RB-26-001
 */
export const generateInvoiceId = async (supabase: SupabaseClient) => {
  const { yy } = istYear();
  const seq = await nextCounter(supabase, "invoice");
  return `INV-RB-${yy}-${seq}`;
};

/**
 * Aegis Activation ID: RB-XXXX-XXXX-XXXX  e.g. RB-BH95-6EG7-KUMN
 *
 * A random, high-entropy key — the single credential that activates the Aegis
 * Command Center desktop app. Stored on the order row (`orders.activation_id`)
 * and printed on the customer's confirmation email / documents. Uses a 32-char
 * alphabet with no ambiguous glyphs (no 0/O, 1/I), so it's easy to read and type.
 * ~60 bits of entropy — not guessable or enumerable.
 *
 * Sync + dependency-free: uses Web Crypto, which exists in both Node 18+
 * (server routes) and the browser (admin console).
 */
const ACTIVATION_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars

export const generateActivationId = (): string => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let key = "";
  for (let i = 0; i < 12; i++) {
    // 256 % 32 === 0, so a raw byte modulo 32 is perfectly unbiased.
    key += ACTIVATION_ALPHABET[bytes[i] % 32];
    if (i === 3 || i === 7) key += "-";
  }
  return `RB-${key}`;
};

/**
 * Sequential Activation Billing ID: AB-000001, AB-000002, …
 * A human-friendly running licence number (starts at 1). Uses the same atomic
 * `counters` table as the order/invoice generators, so numbers never collide.
 */
export const generateActivationBillingId = async (supabase: SupabaseClient) => {
  const seq = await nextCounter(supabase, "activation_billing");
  return `AB-${seq.padStart(6, "0")}`;
};
