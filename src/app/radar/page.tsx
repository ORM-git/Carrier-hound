"use client";

import React, { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
import RadarErrorBoundary from "@/components/radar/RadarErrorBoundary";
import { getAuthUser, signOutUser } from "@/lib/auth/session";
import { getProAccessStatus } from "@/lib/billing/subscription";
import type { User } from "@supabase/supabase-js";

// Dynamically import JobRadarGlobe with SSR disabled for Mapbox GL JS
// NEXT_PUBLIC_CM_GLOBE_DESIGN gates the ported design. Off, the existing globe is what ships; on,
// his new globe mounts in its place. Flipping it is a Cloudflare env change plus a redeploy.
const CM_GLOBE_DESIGN = process.env.NEXT_PUBLIC_CM_GLOBE_DESIGN === "true";

const CmGlobe = dynamic(() => import("@/components/radar/cmGlobe/CmGlobe"), {
  ssr: false,
  // No app bar above this globe (its own dark header is the page's header), so the placeholder fills the
  // viewport rather than leaving the 56px the bar used to take.
  loading: () => (
    <div className="w-full h-[100svh] min-h-[540px] bg-[#070F3A]" aria-busy="true" />
  ),
});

const JobRadarGlobe = dynamic(() => import("@/components/JobRadarGlobe"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[calc(100vh-56px)] min-h-[540px] bg-[#040610] flex flex-col items-center justify-center text-cyan-400 gap-4">
      <div className="relative w-16 h-16">
        <div className="absolute inset-0 rounded-full border-2 border-cyan-500/20 border-t-cyan-400 animate-spin"></div>
        <div
          className="absolute inset-2 rounded-full border-2 border-emerald-500/20 border-b-emerald-400 animate-spin"
          style={{ animationDirection: "reverse" }}
        ></div>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="w-3 h-3 rounded-full bg-cyan-400 animate-ping"></span>
        </div>
      </div>
      <div className="text-center space-y-1">
        <p className="text-sm font-bold tracking-widest uppercase text-cyan-300">
          INITIALIZING 3D GLOBE RADAR...
        </p>
        <p className="text-xs text-slate-400">
          Calibrating orbital telemetry & scanning verified direct job feeds
        </p>
      </div>
    </div>
  ),
});

type AccessState = "checking" | "error" | "pro" | "free";

export default function RadarPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [access, setAccess] = useState<AccessState>("checking");
  /** The session read answered. Until it has, a null user is "not known yet", not a guest (main, 28 Dec 2026). */
  const [authResolved, setAuthResolved] = useState(false);
  // A billing read that keeps failing re-checks for ~20s. A bare "Checking radar access..." spinner for that
  // long is the worst of the outcomes, so after a few seconds the page says it could not confirm the plan and
  // offers the retry. The check itself keeps running: when it lands, the page flips to Pro or Free.
  const [checkingSlow, setCheckingSlow] = useState(false);

  // Spinner only while the request is in flight; a transient failure (network/5xx/timeout,
  // reported by getProAccessStatus as non-definitive, or a throw) shows a retry state instead.
  const checkAccess = useCallback(async () => {
    setAccess("checking");
    try {
      const authUser = await getAuthUser();
      setAuthResolved(true);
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

  // The globe's two heaviest inputs do not depend on the answer the check is waiting for. Measured on
  // live /radar: the check's own billing read starts at 964ms and lands around 1459ms, while
  // /globe/cm-world-map.json and /api/radar do not start until 1768 and 1769ms, so 716KB of map and the
  // aggregate were serialised roughly 800ms behind a check neither needs. Both plans get the globe, so
  // the answer never makes this work wasted. The map is served with max-age=604800 and
  // stale-while-revalidate=86400, so the globe's own fetch is a cache hit, not a second download.
  useEffect(() => {
    if (access !== "checking") return;
    void import("@/components/radar/cmGlobe/CmGlobe");
    void fetch("/globe/cm-world-map.json").catch(() => {});
  }, [access]);

  useEffect(() => {
    if (access !== "checking") {
      setCheckingSlow(false);
      return;
    }
    const t = setTimeout(() => setCheckingSlow(true), 4000);
    return () => clearTimeout(t);
  }, [access]);

  if (access === "checking" && !checkingSlow) {
    return (
      <LoggedInAppShell pageLabel="RADAR" user={user} authResolved={authResolved}>
        <div className="flex-1 flex items-center justify-center min-h-[60vh] p-6">
          <div className="text-center space-y-3" role="status">
            <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs font-semibold text-slate-500">Checking radar access...</p>
          </div>
        </div>
      </LoggedInAppShell>
    );
  }

  if (access === "error" || checkingSlow) {
    return (
      <LoggedInAppShell pageLabel="RADAR" user={user} authResolved={authResolved}>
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

  // Owner, 14 Dec: "Globe ko bhi free kardo bas jobs udhar bhi masked up kardo." The globe, its city reach
  // and its summary line are free; the job rows behind a city stay masked exactly as the feed masks them,
  // and that masking is the server's (/api/radar/jobs resolves the viewer's entitlement per request), so
  // nothing about it depends on this page's idea of the plan. Pro keeps everything it has today.

  return (
    <LoggedInAppShell
      pageLabel="RADAR"
      user={user}
      authResolved={authResolved}
      isPro={access === "pro"}
      hideFooter
      // The ported globe draws its own dark header, which carries the hamburger, the account menu and the
      // plan link. Leaving the white app bar above it stacked two navbars (owner, 14 Dec: keep the dark one).
      // Tied to the same flag as the header itself: with the flag off the old globe has no header of its own,
      // so the bar stays and the page still has exactly one.
      hideTopBar={CM_GLOBE_DESIGN}
      mainClassName="flex-1 w-full relative bg-[#f2f3f5] overflow-hidden flex flex-col"
      // Replay text masking: the globe renders public city/role labels and the visitor's own match badges; no
      // personal text is drawn here, and the fit-diagnostics modal it can open masks itself. Readable labels win.
      maskContent={false}
    >
      {/* The bar used to carry this page's only h1. It stays in the document, out of sight, so the page
          still has a heading for screen readers. */}
      <h1 className="sr-only">Live Job Radar</h1>
      <RadarErrorBoundary>
        {CM_GLOBE_DESIGN ? (
          <CmGlobe
            user={user}
            isPro={access === "pro"}
            onSignOut={async () => {
              await signOutUser();
              router.push("/");
            }}
          />
        ) : (
          // Same answer the shell and the ported globe get: this page's single entitlement read. The globe
          // does not read the plan itself, so the two cannot disagree (owner report, 15 Dec).
          <JobRadarGlobe isPro={access === "pro"} user={user} />
        )}
      </RadarErrorBoundary>
    </LoggedInAppShell>
  );
}
