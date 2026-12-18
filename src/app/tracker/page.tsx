"use client";

import React from "react";
import TrackerPageInner from "@/components/tracker/TrackerPageInner";

/**
 * The /tracker route. A page module is constrained: it may export only `default` plus Next's own allowlist
 * (generateMetadata, dynamic, revalidate, metadata and the rest), and a named component export is rejected outright
 * however it is typed. So the page renders a component and nothing else; the component itself lives in
 * src/components/tracker/TrackerPageInner.tsx and takes whatever props it needs.
 *
 * Both constraints were learned from `next build` on this one file, in a row: props on the page export, then a named
 * export from the page module. tsc and vitest were green through both, because neither runs the page-module check.
 */
export default function TrackerPage() {
  return <TrackerPageInner />;
}
