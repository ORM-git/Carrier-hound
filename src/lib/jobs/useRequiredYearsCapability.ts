"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchJsonShared } from "@/lib/jobs/sharedJsonFetch";
import { savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";

/** A true answer is trusted for at most this long; focus and visibility changes refresh sooner. */
export const YEARS_CAPABILITY_TTL_MS = 5 * 60_000;
const FOCUS_REFRESH_MS = 60_000;
/** The capability request is abandoned (and aborted) after this long: no answer means not ready. */
export const YEARS_CAPABILITY_FETCH_DEADLINE_MS = 5_000;

/**
 * The other flags the same answer carries, for the controls that are only offered when the server would honour
 * them. Read from the one request so two components cannot hold two answers.
 */
export interface JobCapabilityFlags {
  industryFilter: boolean;
  companyTypeFilter: boolean;
  titleExclusions: boolean;
  excludedSkillsFilter: boolean;
  includedSkillsFilter: boolean;
  preferredSkillsRanking: boolean;
}

/**
 * Shared, bounded-freshness readiness of the numeric required-years filter. true only when the server says it can
 * apply it (GET /api/jobs/capabilities: owner gate + service key + live column probe) AND this bundle's own public
 * gate is on (the request is only sent under that gate, so a server-only true would be silently dropped).
 * null = not yet known, false = unavailable or the check failed. refresh() always asks the server and fails closed.
 *
 * `capabilities` is the same answer's other flags. It is emptied on a fresh check - a new open, a new identity -
 * so no control is offered on the previous session's answer, and it is kept on screen while a background recheck
 * (the TTL, focus, visibility) runs inside the same open: a recheck is not a new session, and blanking the
 * controls for a request nobody asked for is a flicker, not honesty. A failed or superseded answer still empties it.
 */
export function useRequiredYearsCapability(): {
  ready: boolean | null;
  checking: boolean;
  capabilities: JobCapabilityFlags | null;
  /** `fresh` = a new session (drawer opened, identity changed): the previous answer is dropped before asking. */
  refresh: (opts?: { fresh?: boolean }) => Promise<boolean>;
} {
  const [ready, setReady] = useState<boolean | null>(null);
  const [capabilities, setCapabilities] = useState<JobCapabilityFlags | null>(null);
  const [checking, setChecking] = useState(false);
  const token = useRef(0);
  const lastAt = useRef(0);
  const refresh = useCallback(async (opts?: { fresh?: boolean }): Promise<boolean> => {
    const mine = ++token.current;
    setChecking(true);
    // Emptied on open, kept during refresh: a stale yes must not survive a new session, but a background recheck
    // within the same session is not a new one, so the last answer stays on screen while it runs.
    if (opts?.fresh) setCapabilities(null);
    let ok = false;
    let payload: any = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    // Set when this check has given up. The retry below must not start a request after that: it would leave a
    // waiter on a shared entry nobody is waiting for any more, and the next refresh would join that request.
    let abandoned = false;
    const timer = setTimeout(() => { abandoned = true; ctl?.abort(); }, YEARS_CAPABILITY_FETCH_DEADLINE_MS);
    try {
      if (typeof fetch === "function") {
        deadlineTimer = undefined;
        const deadline = new Promise<never>((_, rej) => { deadlineTimer = setTimeout(() => rej(new Error("capability deadline")), YEARS_CAPABILITY_FETCH_DEADLINE_MS); });
        // One retry on a failed read. Owner, 13 Dec: a failed capability read must not quietly take the Pro filter
        // controls away for the session, and one blip used to do exactly that (the answer is dropped and every
        // control that depends on it is offered as unavailable until the next refresh). Still fails closed - a second
        // failure is the same "no answer" as before - and the deadline above still bounds the pair, so a hung read
        // cannot become two hung reads.
        const once = async (): Promise<any> => {
          // Shared in flight with countryEqualityFromCapabilities, which reads the same endpoint on the same load.
          // The deadline above still bounds this call, and it is passed down so the shared entry learns when this
          // caller has given up: without that, a request that never settles stays shared and the next refresh joins
          // it, which is how the years filter stayed unavailable until reload. The request itself is not aborted,
          // because the other reader has no deadline of its own and is still entitled to the answer.
          return await fetchJsonShared<any>("/api/jobs/capabilities", {
            cache: "no-store",
            deadlineMs: YEARS_CAPABILITY_FETCH_DEADLINE_MS,
          });
        };
        const read = (async () => {
          const first = await once().catch(() => null);
          if (first) return first;
          if (abandoned) throw new Error("capability deadline");
          return await once();
        })();
        read.catch(() => {});
        const j = await Promise.race([read, deadline]);
        payload = j ?? null;
        ok = j?.requiredYearsFilter === true && savedFeedConstraintsEnforced();
      }
    } catch {
      ok = false;
    } finally {
      clearTimeout(timer);
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    }
    if (mine === token.current) {
      lastAt.current = Date.now();
      setReady(ok);
      // Booleans only, and only when there was an answer: a failed or aborted check leaves nothing to offer.
      setCapabilities(payload ? {
        industryFilter: payload.industryFilter === true,
        companyTypeFilter: payload.companyTypeFilter === true,
        titleExclusions: payload.titleExclusions === true,
        includedSkillsFilter: payload.includedSkillsFilter === true,
        excludedSkillsFilter: payload.excludedSkillsFilter === true,
        preferredSkillsRanking: payload.preferredSkillsRanking === true,
      } : null);
      setChecking(false);
    }
    // An answer that a newer check has superseded (or an unmounted hook) must not authorise anything.
    return mine === token.current && ok;
  }, []);
  useEffect(() => {
    void refresh();
    const stale = () => Date.now() - lastAt.current > FOCUS_REFRESH_MS;
    const onFocus = () => { if (stale()) void refresh(); };
    const onVisible = () => { if (typeof document !== "undefined" && document.visibilityState === "visible" && stale()) void refresh(); };
    const timer = setInterval(() => void refresh(), YEARS_CAPABILITY_TTL_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      token.current++;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);
  return { ready, checking, capabilities, refresh };
}
