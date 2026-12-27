"use client";

import React from "react";
import Link from "next/link";

interface RadarErrorBoundaryProps {
  children: React.ReactNode;
}

interface RadarErrorBoundaryState {
  failed: boolean;
}

/**
 * Keeps a crash inside the 3D globe from taking the whole route down. Without this, a throw in the
 * globe (a WebGL context that dies mid-flight, a marker update on a half-built scene) reached the
 * route error boundary, whose "Try again" only re-mounted the same globe and threw again.
 *
 * The fallback is the same kind of message the no-WebGL view shows, plus a link that always works.
 * No retry button on purpose: re-mounting a globe that just crashed is what looped before.
 */
export default class RadarErrorBoundary extends React.Component<
  RadarErrorBoundaryProps,
  RadarErrorBoundaryState
> {
  state: RadarErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): RadarErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error("[radar] the 3D globe crashed", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        data-testid="radar-globe-error"
        className="absolute inset-0 z-10 overflow-y-auto p-6 flex flex-col items-center justify-center bg-slate-950/95 text-center"
      >
        <div className="max-w-xl p-8 rounded-2xl bg-slate-900/80 border border-cyan-500/30">
          <h2 className="text-2xl font-bold text-white mb-2">The 3D radar could not start</h2>
          <p className="text-slate-300 text-sm mb-6">
            Something went wrong drawing the globe on this device. Every verified role is still in the job
            feed.
          </p>
          <Link
            href="/jobs"
            className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-full bg-cyan-500 text-slate-950 text-sm font-bold hover:bg-cyan-400 transition-colors"
          >
            Browse jobs
          </Link>
        </div>
      </div>
    );
  }
}
