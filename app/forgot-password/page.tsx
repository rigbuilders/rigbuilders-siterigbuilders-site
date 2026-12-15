"use client";

import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { toast } from "sonner"; // <--- IMPORT SONNER
import Turnstile from "@/components/Turnstile";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    if (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY && !captchaToken) {
      toast.error("Please complete the verification challenge.");
      setLoading(false);
      return;
    }

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/update-password`,
        captchaToken: captchaToken || undefined,
      });

      if (error) throw error;

      // CINEMATIC SUCCESS TOAST
      toast.success("Reset Link Sent", { 
        description: "Please check your inbox (and spam) for the recovery link.",
        duration: 5000,
      });

    } catch (err: any) {
      // CINEMATIC ERROR TOAST
      toast.error("Request Failed", { 
        description: err.message || "We could not find an account with that email." 
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-rb-black min-h-screen text-white font-saira flex flex-col relative">

      {/* Background Ambience */}
      <div className="fixed top-0 left-0 w-full h-[500px] bg-rb-orange/5 blur-[120px] pointer-events-none z-0" />

      <Navbar />

      <div className="flex-grow pt-32 pb-12 flex items-center justify-center px-6 relative z-10 overflow-hidden">
        <div className="w-full max-w-md bg-rb-surface p-8 rounded-xl border border-rb-line shadow-2xl">
          <h1 className="font-orbitron text-2xl font-bold mb-4 text-white">Reset Password</h1>
          <p className="text-rb-silver text-sm mb-8">
            Enter the email address associated with your Rig Builders account.
          </p>
          
          {/* OLD MESSAGE BOX REMOVED - Handled by Toast now */}

          <form onSubmit={handleReset} className="space-y-6">
            <div>
                <label className="block text-xs uppercase tracking-wider text-rb-silver mb-2 font-bold">Email Address</label>
                <input 
                  type="email" 
                  required 
                  placeholder="you@example.com"
                  className="w-full bg-rb-black border border-rb-line rounded p-4 text-white focus:border-rb-orange outline-none transition-colors"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
            </div>
            
            <Turnstile onToken={setCaptchaToken} />

            <button
                disabled={loading}
                className="w-full py-4 bg-rb-orange text-rb-orange-ink rounded font-orbitron font-bold uppercase tracking-widest hover:bg-rb-orange-deep transition-all shadow-[0_0_24px_-6px_rgba(255,90,31,0.6)] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? "Sending..." : "Send Reset Link"}
            </button>
          </form>
        </div>
      </div>
      <Footer />
    </div>
  );
}