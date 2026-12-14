"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { claimAndTrackSignupOnLoad } from "@/lib/analytics/signupFunnel";

/**
 * Records the funnel signup on the first page load that can write it, for signups whose callback page handed
 * off before a consent record existed. Mounted in the root layout next to PostHogProvider; it renders nothing
 * and every failure is a no-op. See src/lib/analytics/signupFunnel.ts for why it exists.
 */
export default function SignupFunnelCatchUp() {
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getSession();
        const user = data?.session?.user;
        if (cancelled || !user?.id) return;
        claimAndTrackSignupOnLoad(user, window.location.pathname);
      } catch {
        // fail-open: analytics never blocks a page load
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
}
