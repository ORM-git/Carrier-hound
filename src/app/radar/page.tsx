"use client";

import React, { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
import ProLockScreen from "@/components/billing/ProLockScreen";
import RadarGlobeBoot from "@/components/radar/RadarGlobeBoot";
import { getAuthUser } from "@/lib/auth/session";
import { getProAccessStatus } from "@/lib/billing/subscription";
import type { User } from "@supabase/supabase-js";

// Dynamically import JobRadarGlobe with SSR disabled for Mapbox GL JS
const JobRadarGlobe = dynamic(() => import("@/components/JobRadarGlobe"), {
  ssr: false,
  loading: () => <RadarGlobeBoot />,
});

// The default globe texture is ~640KB, and it used to be requested only after the Pro
// check had resolved and the globe chunk had run, so a cold visit serialised the page's
// largest asset behind its slowest check (issue #1598). Warming it at mount downloads it
// alongside the check instead. Keep in step with GLOBE_MAP_TEXTURES.dots in
// components/JobRadarGlobe.tsx.
const DEFAULT_GLOBE_TEXTURE = "/globe/earth-radar-boundaries.png";

type AccessState = "checking" | "error" | "pro" | "free";

export default function RadarPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [access, setAccess] = useState<AccessState>("checking");

  // Spinner only while the request is in flight; a transient failure (network/5xx/timeout,
  // reported by getProAccessStatus as non-definitive, or a throw) shows a retry state instead.
  const checkAccess = useCallback(async () => {
    setAccess("checking");
    try {
      const authUser = await getAuthUser();
      if (!authUser) {
        router.replace("/login?returnTo=/radar");
        return;
      }
      setUser(authUser);
      const proRes = await getProAccessStatus(authUser.id);
      setAccess(proRes.isPro ? "pro" : proRes.isDefinitive ? "free" : "error");
    } catch {
      setAccess("error");
    }
  }, [router]);

  // Warm the default globe texture in parallel with the access check, so the globe is not
  // waiting on ~640KB that only starts downloading once the check has resolved.
  useEffect(() => {
    const warm = new Image();
    warm.decoding = "async";
    warm.src = DEFAULT_GLOBE_TEXTURE;
  }, []);

  useEffect(() => {
    void checkAccess();
    // Entitlement lifecycle: re-check when the subscription or session changes (purchase, expiry, sign-out).
    const onChange = () => void checkAccess();
    window.addEventListener("careermonke_pro_updated", onChange);
    window.addEventListener("careermonke_auth_updated", onChange);
    return () => {
      window.removeEventListener("careermonke_pro_updated", onChange);
      window.removeEventListener("careermonke_auth_updated", onChange);
    };
  }, [checkAccess]);

  if (access === "checking") {
    return (
      <LoggedInAppShell pageLabel="RADAR" user={user} isPro={false}>
        <div className="flex-1 flex items-center justify-center min-h-[60vh] p-6">
          <div className="text-center space-y-3" role="status">
            <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs font-semibold text-slate-500">Checking radar access...</p>
          </div>
        </div>
      </LoggedInAppShell>
    );
  }

  if (access === "error") {
    return (
      <LoggedInAppShell pageLabel="RADAR" user={user} isPro={false}>
        <div className="flex-1 flex items-center justify-center min-h-[60vh] p-6">
          <div className="text-center space-y-3" role="alert">
            <p className="text-sm font-semibold text-slate-700">We couldn&apos;t verify your radar access.</p>
            <p className="text-xs text-slate-500">Check your connection and try again.</p>
            <button
              type="button"
              onClick={() => void checkAccess()}
              data-testid="radar-access-retry"
              className="px-4 py-2 rounded-full text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              Try again
            </button>
          </div>
        </div>
      </LoggedInAppShell>
    );
  }

  // Definitively signed-in non-Pro
  if (access === "free") {
    return (
      <LoggedInAppShell pageLabel="RADAR" user={user} isPro={false}>
        <ProLockScreen kind="radar" />
      </LoggedInAppShell>
    );
  }

  return (
    <LoggedInAppShell
      pageLabel="RADAR"
      user={user}
      isPro={true}
      hideFooter
      mainClassName="flex-1 w-full relative bg-[#f2f3f5] overflow-hidden flex flex-col"
    >
      <JobRadarGlobe />
    </LoggedInAppShell>
  );
}
