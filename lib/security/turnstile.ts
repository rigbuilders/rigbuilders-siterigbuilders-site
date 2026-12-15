// Server-side verification of a Cloudflare Turnstile token.
//
// Graceful: if TURNSTILE_SECRET_KEY isn't set, verification is SKIPPED (returns
// true) so the app works before Turnstile is provisioned. Once the secret is
// set, a missing/invalid token is rejected.

export const turnstileConfigured = Boolean(process.env.TURNSTILE_SECRET_KEY);

export async function verifyTurnstile(token: string | undefined | null, ip?: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;          // not configured → don't block
  if (!token) return false;          // configured but no token → reject
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip && ip !== "unknown") body.set("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({ success: false }));
    return !!data.success;
  } catch {
    return false;                    // network error with Turnstile ON → reject
  }
}
