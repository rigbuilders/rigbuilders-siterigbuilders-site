// Lightweight, dependency-free rate limiter backed by Upstash Redis's REST API.
//
// WHY no @upstash/ratelimit package: this keeps the bundle lean and avoids a
// build-time dependency. It talks to Upstash over plain fetch (fixed-window
// counter: INCR + EXPIRE NX), which is plenty for abuse-prevention.
//
// Graceful by design:
//  • If UPSTASH_REDIS_REST_URL / _TOKEN aren't set, every call is ALLOWED
//    (so local dev and un-provisioned environments are never blocked).
//  • On any Redis/network error we FAIL OPEN (allow) — a limiter outage must
//    never take the site down. The trade-off is acceptable for anti-bot use.

const URL_ = process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;

export const rateLimitConfigured = Boolean(URL_ && TOKEN);

export interface RateResult { success: boolean; remaining: number; limit: number }

/**
 * Fixed-window rate limit. Returns success=false once `limit` is exceeded
 * within `windowSec`. `key` should already include the scope + identifier,
 * e.g. `chat:<visitorId>` or `fp:<ip>`.
 */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<RateResult> {
  if (!rateLimitConfigured) return { success: true, remaining: limit, limit };
  const k = `rl:${key}`;
  try {
    const res = await fetch(`${URL_}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify([
        ["INCR", k],
        ["EXPIRE", k, String(windowSec), "NX"],
      ]),
      cache: "no-store",
    });
    if (!res.ok) return { success: true, remaining: limit, limit }; // fail open
    const data = await res.json();
    const count = Number(data?.[0]?.result ?? 0);
    return { success: count <= limit, remaining: Math.max(0, limit - count), limit };
  } catch {
    return { success: true, remaining: limit, limit }; // fail open
  }
}

/** Best-effort client IP from the usual proxy headers (Vercel sets these). */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "unknown";
}

/** Standard 429 response with a Retry-After hint. */
export function tooMany(message = "Too many requests. Please slow down and try again shortly.", retryAfterSec = 60) {
  return new Response(JSON.stringify({ error: message }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": String(retryAfterSec) },
  });
}
