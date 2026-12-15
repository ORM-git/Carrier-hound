"use client";

import { useEffect } from "react";

/**
 * Registers /sw.js on the production site only, versioned by the deploy's commit.
 *
 * The worker is registered as /sw.js?v=<build id> and names its cache after that id, so a new deploy gets a new cache
 * and the previous build's chunks are deleted once this worker controls the page. Before this the cache was one
 * constant name for every deploy ("cm-sw-v1"), which meant the activate cleanup could never delete anything and a
 * reader - or a live check - could keep running an older build's shell after a deploy.
 *
 * Previews register nothing, and clear a worker an earlier preview left behind: every preview shares an alias origin,
 * so a worker there serves one build's shell to the next build's check.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    // CF_PAGES_COMMIT_SHA is inlined at build time by next.config.mjs, so this is the deploy's own commit and not a
    // constant that survives a deploy. When the build never went through Pages the value is empty and the worker is
    // registered unversioned: a version that is not unique per deploy is the same bug with a new name, so nothing is
    // invented to fill the gap.
    const build = (process.env.NEXT_PUBLIC_CM_BUILD_ID || "").trim();
    const isProductionHost = window.location.hostname === "careermonke.com" || window.location.hostname === "www.careermonke.com";
    if (!isProductionHost) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((r) => r.unregister())))
        .catch(() => undefined);
      return;
    }
    navigator.serviceWorker.register(build ? `/sw.js?v=${encodeURIComponent(build)}` : "/sw.js").catch(() => {
      // Registration failures are non-fatal; the site works without a SW.
    });
  }, []);

  return null;
}
