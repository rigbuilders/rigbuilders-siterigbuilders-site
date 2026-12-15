"use client";

import { useEffect, useRef } from "react";

// Cloudflare Turnstile widget. Renders nothing (and reports an empty token) when
// NEXT_PUBLIC_TURNSTILE_SITE_KEY isn't set, so forms keep working before it's
// provisioned. Calls onToken with the solved token (or "" when it resets/errors).

declare global {
  interface Window { turnstile?: any; __tsLoading?: boolean }
}

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

export default function Turnstile({ onToken, className }: { onToken: (token: string) => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onToken);
  cb.current = onToken;

  useEffect(() => {
    if (!SITE_KEY) return;
    let widgetId: string | undefined;

    const render = () => {
      if (!window.turnstile || !ref.current || ref.current.dataset.rendered) return;
      ref.current.dataset.rendered = "1";
      widgetId = window.turnstile.render(ref.current, {
        sitekey: SITE_KEY,
        callback: (t: string) => cb.current(t),
        "error-callback": () => cb.current(""),
        "expired-callback": () => cb.current(""),
        "timeout-callback": () => cb.current(""),
      });
    };

    if (window.turnstile) {
      render();
    } else {
      const existing = document.getElementById("cf-turnstile-script");
      if (!existing) {
        const s = document.createElement("script");
        s.id = "cf-turnstile-script";
        s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
        s.async = true; s.defer = true;
        s.onload = render;
        document.head.appendChild(s);
      } else {
        existing.addEventListener("load", render);
      }
    }

    return () => {
      try { if (widgetId && window.turnstile) window.turnstile.remove(widgetId); } catch { /* ignore */ }
      if (ref.current) delete ref.current.dataset.rendered;
    };
  }, []);

  if (!SITE_KEY) return null;
  return <div ref={ref} className={className} />;
}
