"use client";

import React, { useEffect, useState } from "react";

/**
 * The dynamic() loading fallback for the /radar globe (issue #1598, issues-doc row 13).
 *
 * The globe chunk plus its ~1MB of startup textures can take a long time on a cold visit,
 * and the old fallback showed "INITIALIZING 3D GLOBE RADAR..." with no end: if the chunk
 * never arrived, that label stayed forever. This keeps the label for the first few seconds,
 * then says how long it has been, then gives up and offers a way out. It never renders a
 * failure as a permanent loading state.
 */
export const RADAR_BOOT_SLOW_MS = 6_000;
export const RADAR_BOOT_FAILED_MS = 20_000;

export default function RadarGlobeBoot() {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setElapsedMs((ms) => ms + 1000), 1000);
    return () => window.clearInterval(id);
  }, []);

  const seconds = Math.round(elapsedMs / 1000);
  const slow = elapsedMs >= RADAR_BOOT_SLOW_MS;
  const failed = elapsedMs >= RADAR_BOOT_FAILED_MS;

  if (failed) {
    return (
      <div
        className="w-full h-[calc(100vh-56px)] min-h-[540px] bg-[#040610] flex flex-col items-center justify-center gap-3 px-6 text-center"
        role="alert"
      >
        <p className="text-sm font-bold tracking-widest uppercase text-amber-300">
          The 3D globe did not start
        </p>
        <p className="text-xs text-slate-400 max-w-sm">
          It has been {seconds} seconds. That is longer than this page should ever take, so
          something on the way is stuck.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-4 py-2 rounded-full text-xs font-bold text-white bg-blue-600 hover:bg-blue-700"
        >
          Reload the radar
        </button>
      </div>
    );
  }

  return (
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
          {slow ? `Still starting the 3D globe — ${seconds}s` : "INITIALIZING 3D GLOBE RADAR..."}
        </p>
        <p className="text-xs text-slate-400">
          {slow
            ? "Slower than usual. You can keep waiting, or reload if it stalls."
            : "Calibrating orbital telemetry & scanning verified direct job feeds"}
        </p>
      </div>
    </div>
  );
}
