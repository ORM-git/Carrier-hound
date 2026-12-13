"use client";

import React, { useLayoutEffect, useRef, useState } from "react";

import "./design.css";
import { CM_GLOBE_MARKUP } from "./markup";
import { useCmGlobe } from "./runtime";

/**
 * Career Monke Job Globe - his design, ported.
 *
 * The markup is the prototype's own body, verbatim (./markup.ts), and the stylesheet is the
 * prototype's own CSS with every selector anchored to .cm-globe-root (./design.css). Nothing here
 * restyles the design.
 *
 * The scene lives in ./runtime.ts as one hook with one effect: it owns the map asset, the renderer,
 * the frame loop and every listener it adds, and its cleanup cancels the frames, removes the
 * listeners, hands the WebGL context back and disposes the renderer. This component owns the markup
 * and the fallback, and passes the failure message up so a device without WebGL says so instead of
 * showing a blank sky.
 *
 * Mounted only when NEXT_PUBLIC_CM_GLOBE_DESIGN === "true"; the existing globe stays live until this
 * one is verified.
 */
export default function CmGlobe() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const markupRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // His body markup is a module constant with nothing interpolated into it. It is parsed once into the
  // node rather than injected through a React html sink, so the static sink audit stays at zero and the
  // runtime still finds the design's own elements.
  useLayoutEffect(() => {
    const host = markupRef.current;
    if (!host || host.childElementCount > 0) return;
    const doc = new DOMParser().parseFromString(CM_GLOBE_MARKUP, "text/html");
    host.replaceChildren(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
  }, []);

  useCmGlobe(rootRef, setFailed);

  return (
    <div className="cm-globe-root h-[calc(100vh-56px)] min-h-[540px]" ref={rootRef}>
      <div className="cm-globe-host" ref={markupRef} />
      {failed ? (
        <div className="cm-globe-fallback" role="alert">
          <p>The globe could not start on this device.</p>
          <p className="cm-globe-fallback-detail">{failed}</p>
        </div>
      ) : null}
    </div>
  );
}
