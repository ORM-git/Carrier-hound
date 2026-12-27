"use client";

/**
 * The demo funnel's flags, one provider at the top of the page and one hook for every surface below it.
 *
 * Owner, 14 Dec: the funnel spans three lanes - the flow (this module's owner), how a card renders in each demo
 * state, and the filter bar's paywall. A shared context is what lets the card and filter lanes read the demo state
 * without the page threading props through every card call site, and without either lane owning the state.
 *
 * Outside the demo the value is DEMO_FLAGS_OFF, so a surface can call the hook unconditionally and read `false`.
 */

import React, { createContext, useContext } from "react";
import { DEMO_FLAGS_OFF, type DemoFlags } from "@/lib/demo/demoFunnel";

const DemoFunnelContext = createContext<DemoFlags>(DEMO_FLAGS_OFF);

export function DemoFunnelProvider({ flags, children }: { flags: DemoFlags; children: React.ReactNode }) {
  return <DemoFunnelContext.Provider value={flags}>{children}</DemoFunnelContext.Provider>;
}

export function useDemoFunnel(): DemoFlags {
  return useContext(DemoFunnelContext);
}

export default DemoFunnelContext;
