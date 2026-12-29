"use client";

import { useEffect } from "react";
import { FIRST_LOOK_MS, createStaleBuildGuard } from "@/lib/build/staleBuild";

/**
 * Mounts the stale-build guard for every page.
 *
 * The failure it exists for is a tab that was left open across a deploy: the shell it already painted stays, and the
 * route the reader asks for next renders nothing under it. Nothing on the page can tell that apart from a broken
 * site, so the guard compares this document's build with the one the server serves and reloads once when they differ.
 *
 * The listeners are added and removed in THIS effect, deliberately (29 Dec 2026). The guard used to register them
 * itself and return a cleanup from a nested function: the lifecycle audit reads that as listeners that are never
 * removed, and it was right about the runtime too - a second init stacked another four listeners on `window` that
 * never came off. Same four references on the way out, so a remount leaves nothing behind, and the cleanup is safe to
 * run twice.
 *
 * Mounted in the root layout next to the service worker registrar, because it is the same kind of thing: a fact about
 * the deploy that no page owns. It renders nothing.
 */
export function StaleBuildWatcher() {
  useEffect(() => {
    const guard = createStaleBuildGuard();
    if (!guard) return;

    const firstLook = window.setTimeout(guard.checkIfDue, FIRST_LOOK_MS);
    document.addEventListener("visibilitychange", guard.onVisibilityChange);
    window.addEventListener("focus", guard.checkIfDue);
    window.addEventListener("error", guard.onError);
    window.addEventListener("unhandledrejection", guard.onUnhandledRejection);

    return () => {
      window.clearTimeout(firstLook);
      document.removeEventListener("visibilitychange", guard.onVisibilityChange);
      window.removeEventListener("focus", guard.checkIfDue);
      window.removeEventListener("error", guard.onError);
      window.removeEventListener("unhandledrejection", guard.onUnhandledRejection);
    };
  }, []);

  return null;
}
