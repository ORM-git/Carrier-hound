"use client";

import { useEffect } from "react";
import { initStaleBuildGuard } from "@/lib/build/staleBuild";

/**
 * Mounts the stale-build guard for every page.
 *
 * The failure it exists for is a tab that was left open across a deploy: the shell it already painted stays, and the
 * route the reader asks for next renders nothing under it. Nothing on the page can tell that apart from a broken
 * site, so the guard compares this document's build with the one the server serves and reloads once when they differ.
 *
 * Mounted in the root layout next to the service worker registrar, because it is the same kind of thing: a fact about
 * the deploy that no page owns. It renders nothing.
 */
export function StaleBuildWatcher() {
  useEffect(() => initStaleBuildGuard(), []);
  return null;
}
