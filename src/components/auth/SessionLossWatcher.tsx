"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { noteSignedOut } from "@/lib/auth/sessionLoss";

/**
 * Records whether the session ended because the reader signed out or because it was destroyed underneath them.
 *
 * Owner report 13 Dec: a second tab lost a refresh-token race, the auth SDK wiped the shared session, and the tab that
 * won was logged out too. The reader was then shown a bare login form with no explanation, which reads as the product
 * forgetting them. The marker this sets is what lets /login say "your session ended" instead of nothing.
 *
 * It listens and writes one sessionStorage key; it never blocks, redirects or renders anything, so a failure here
 * cannot affect sign-in.
 */
export default function SessionLossWatcher() {
  useEffect(() => {
    let cancelled = false;
    let subscription: { unsubscribe: () => void } | null = null;
    try {
      const supabase = createClient();
      const { data } = supabase.auth.onAuthStateChange((event: string) => {
        if (cancelled || event !== "SIGNED_OUT") return;
        try {
          noteSignedOut();
        } catch {
          // fail-open: the marker is a nicety, never a dependency
        }
      });
      subscription = data?.subscription ?? null;
    } catch {
      // fail-open: no client, no marker
    }
    return () => {
      cancelled = true;
      try {
        subscription?.unsubscribe();
      } catch {
        // ignore
      }
    };
  }, []);

  return null;
}
