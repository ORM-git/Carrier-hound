"use client";

import React from "react";
import { reportClientError } from "@/components/monitoring/GlobalErrorReporter";

interface FeedRowBoundaryProps {
  /** The row this boundary owns. Used for the report only; the caller keys the boundary by it. */
  jobId?: string;
  children: React.ReactNode;
}

interface FeedRowBoundaryState {
  failed: boolean;
}

/**
 * Keeps one job card's crash inside that card.
 *
 * Owner, 13 Dec: a signed-in Pro reader must not be able to reach an error page anywhere on the feed. A card is the
 * densest render in the product - a score, a salary, a company, a location, a role - and every one of those comes
 * off the wire. One unexpected value used to throw during render, and a throw anywhere under /jobs reached the
 * route's error boundary, which replaces the whole page with "Unable to load jobs" and takes the filters, the tabs
 * and the other 24 rows with it.
 *
 * This boundary drops the one card that threw and reports it, so the list keeps what it had. Nothing is shown in
 * its place: no copy, no placeholder, no layout change - a row that cannot be drawn is a row that is not there.
 * The failure is not silent, though: it goes to the same consent-gated reporter every other client error uses, so
 * a card that keeps dropping out shows up in the logs instead of only in a screenshot.
 */
export default class FeedRowBoundary extends React.Component<FeedRowBoundaryProps, FeedRowBoundaryState> {
  state: FeedRowBoundaryState = { failed: false };

  static getDerivedStateFromError(): FeedRowBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    reportClientError(
      error instanceof Error ? error : new Error(`job card render failed: ${String(error)}`)
    );
    console.error("[jobs] a job card failed to render and was dropped", this.props.jobId ?? "(no id)", error);
  }

  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}
