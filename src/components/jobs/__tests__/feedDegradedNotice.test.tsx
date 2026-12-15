// @vitest-environment jsdom
// Owner, 14 Dec: a degraded page must say which fallback it is. The deadline fallback is not a widened search,
// it is an unranked page with no scores and no salary, and it must say so and offer the retry.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FeedDegradedNotice from "@/components/jobs/FeedDegradedNotice";

afterEach(cleanup);

describe("the line above a degraded list", () => {
  it("names the unranked fallback and offers a retry", () => {
    const onRetry = vi.fn();
    render(<FeedDegradedNotice reason="deadline-fallback" onRetry={onRetry} />);

    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/could not be ranked in time/i);
    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/scores and salary are missing/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps the widened-set sentence for the pool fallback", () => {
    render(<FeedDegradedNotice reason="pool-timeout-fallback" onRetry={() => {}} />);

    expect(screen.getByTestId("feed-degraded-wider").textContent).toMatch(/wider than your filters/i);
    expect(screen.queryByTestId("feed-degraded-deadline")).toBeNull();
  });

  it("says the widened sentence when the server gave no reason", () => {
    render(<FeedDegradedNotice reason={null} />);

    expect(screen.getByTestId("feed-degraded-wider").textContent).toMatch(/wider than your filters/i);
  });

  it("names a page whose rows carry no score, and offers the retry", () => {
    // A signed-in page with rows and no computed score: the rows are the reader's own answer, the number is
    // what the route could not produce. It says that instead of leaving 25 "Not scored yet" tiles to explain
    // themselves.
    const onRetry = vi.fn();
    render(<FeedDegradedNotice reason="scores-unavailable" onRetry={onRetry} />);

    expect(screen.getByTestId("feed-degraded-scores").textContent).toMatch(/without a match score/i);
    expect(screen.queryByTestId("feed-degraded-deadline")).toBeNull();
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("names the preview fallback as a list the reader did not ask for", () => {
    // A 5xx on the search is answered from the general list: defensible, but it must not pass itself off as the
    // search the reader ran. Same line, same register, its own words.
    const onRetry = vi.fn();
    render(<FeedDegradedNotice reason="preview-fallback" onRetry={onRetry} />);

    expect(screen.getByTestId("feed-degraded-preview").textContent).toMatch(/could not be loaded from your search/i);
    expect(screen.getByTestId("feed-degraded-preview").textContent).toMatch(/recent jobs instead/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
