"use client";

import React, { useEffect, useRef, useState } from "react";

import "./design.css";
import { CM_GLOBE_MARKUP } from "./markup";

/**
 * Career Monke Job Globe - his design, ported.
 *
 * The markup is the prototype's own body, verbatim (./markup.ts), and the stylesheet is the
 * prototype's own CSS with every selector anchored to .cm-globe-root (./design.css). Nothing here
 * restyles the design. The runtime that paints the globe and drives the drawer lives in
 * ./runtime.ts and receives real data only: city counts from /api/radar, city jobs from
 * /api/radar/jobs, and per-city weekly counts derived from posted_at.
 *
 * Mounted only when NEXT_PUBLIC_CM_GLOBE_DESIGN === "true"; the existing globe stays live until
 * this one is verified.
 */
export default function CmGlobe() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let teardown: (() => void) | undefined;

    (async () => {
      try {
        const mod = await import("./runtime");
        if (cancelled || !rootRef.current) return;
        teardown = await mod.mountCmGlobe(rootRef.current);
      } catch (err: any) {
        if (!cancelled) setFailed(err?.message || "The globe could not start.");
      }
    })();

    return () => {
      cancelled = true;
      teardown?.();
    };
  }, []);

  return (
    <div className="cm-globe-root h-[calc(100vh-56px)] min-h-[540px]" ref={rootRef}>
      <div dangerouslySetInnerHTML={{ __html: CM_GLOBE_MARKUP }} />
      {failed ? (
        <div className="cm-globe-fallback" role="alert">
          <p>The globe could not start on this device.</p>
          <p className="cm-globe-fallback-detail">{failed}</p>
        </div>
      ) : null}
    </div>
  );
}
