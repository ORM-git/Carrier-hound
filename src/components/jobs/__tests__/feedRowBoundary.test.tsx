// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const reportClientError = vi.fn();
vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: (e: unknown) => reportClientError(e) }));

import FeedRowBoundary from "@/components/jobs/FeedRowBoundary";

/**
 * Owner, 13 Dec: a signed-in Pro reader must not be able to reach an error page anywhere on the feed.
 *
 * A throw under /jobs used to reach the route's error boundary, which replaces the whole page with "Unable to load
 * jobs" - the filters, the tabs, the count and the other 24 rows go with it. One card now owns its own failure: the
 * row that threw is dropped and the rest of the list renders, with the failure reported rather than swallowed.
 */

function Boom(): React.ReactElement {
  throw new Error("a job row threw while rendering");
}

beforeEach(() => {
  reportClientError.mockClear();
  // React prints the caught error itself; the boundary is doing its job, so keep the test output readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FeedRowBoundary", () => {
  it("drops the card that threw and renders the rest of the list", () => {
    render(
      <div>
        <FeedRowBoundary jobId="job-a">
          <span>card a</span>
        </FeedRowBoundary>
        <FeedRowBoundary jobId="job-b">
          <Boom />
        </FeedRowBoundary>
        <FeedRowBoundary jobId="job-c">
          <span>card c</span>
        </FeedRowBoundary>
      </div>
    );

    expect(screen.getByText("card a")).toBeInTheDocument();
    expect(screen.getByText("card c")).toBeInTheDocument();
    // Nothing is put in the failed card's place: no placeholder, no copy, no layout of its own.
    expect(screen.queryByText(/threw while rendering/)).toBeNull();
  });

  it("reports the failure instead of swallowing it", () => {
    render(
      <FeedRowBoundary jobId="job-b">
        <Boom />
      </FeedRowBoundary>
    );

    expect(reportClientError).toHaveBeenCalledTimes(1);
    const reported = reportClientError.mock.calls[0][0] as Error;
    expect(reported).toBeInstanceOf(Error);
    expect(reported.message).toContain("threw while rendering");
  });

  it("renders its children untouched when nothing throws", () => {
    render(
      <FeedRowBoundary jobId="job-a">
        <span>card a</span>
      </FeedRowBoundary>
    );
    expect(screen.getByText("card a")).toBeInTheDocument();
    expect(reportClientError).not.toHaveBeenCalled();
  });
});
