"use client";

/**
 * The sign-in branch: what a signed-in reader sees when their signup is not finished yet.
 *
 * Owner, 16 Dec 2026 (app chat): "agar koi landing page me sign in he usko signin me check karna ki sign up he kii
 * nhi agar he to thk he agar nhi kiya to usko sign up and view demo ka dono ka option dena" - when someone signs in,
 * check whether they have finished signing up. If they have, they go straight in (the middleware already sends a
 * finished account to /jobs, and this page re-checks rather than trusting the caller). If they have not, they get
 * both options, side by side, neither hidden and neither preselected:
 *
 *   Sign up     continue the signup they started: payment comes next, then onboarding and the resume.
 *   View demo   open the demo, which runs before payment now, with the placeholder score.
 *
 * The two destinations are the ones the flow already uses - /pricing carries the rest of the chain in its own `next`,
 * and /demo is the demo's own entry - so this page adds a choice, not a route.
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

type Phase = "checking" | "choose" | "complete";

export default function StartPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("checking");

  useEffect(() => {
    let cancelled = false;
    // The destination this reader arrived with, validated the way every other return path in the app validates it:
    // a same-site absolute path, never a protocol-relative one. /jobs is only the fallback.
    const requested = new URLSearchParams(window.location.search).get("next") || "";
    const returnTo =
      requested.startsWith("/") && !requested.startsWith("//") && !requested.includes("\\") ? requested : "/jobs";
    (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getSession();
        const token = data?.session?.access_token;
        if (!token) {
          // No session: the login door is the only place to be - and it carries where this reader was actually
          // going, not a hardcoded /jobs. /start can be reached with its own next= (the hand-off sets one), and
          // replacing it with /jobs would drop the reader somewhere they did not ask for once they sign in.
          router.replace(`/login?returnTo=${encodeURIComponent(returnTo)}`);
          return;
        }
        const res = await fetch("/api/account/status", { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) {
          // A read that failed is not evidence about the reader: show the choice rather than deciding for them.
          if (!cancelled) setPhase("choose");
          return;
        }
        const status = await res.json();
        if (status?.deletionPending) {
          router.replace("/settings?tab=privacy&state=deletion_pending");
          return;
        }
        if (cancelled) return;
        if (status?.onboardingCompleted) {
          setPhase("complete");
          router.replace("/jobs");
          return;
        }
        setPhase("choose");
      } catch {
        if (!cancelled) setPhase("choose");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (phase === "complete") return null;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-sm space-y-4 text-center">
        <h1 className="text-lg font-bold text-zinc-900">How do you want to start?</h1>
        <p className="text-sm leading-relaxed text-zinc-600">
          Your signup is not finished yet. Continue it, or look around the demo first.
        </p>
        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            data-testid="start-signup"
            onClick={() => router.push("/pricing?next=%2Fonboarding%3Fnext%3D%2Fjobs")}
            className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
          >
            Sign up
          </button>
          <button
            type="button"
            data-testid="start-demo"
            onClick={() => router.push("/demo")}
            className="min-h-[44px] px-5 rounded-full text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition"
          >
            View demo
          </button>
        </div>
      </div>
    </div>
  );
}
