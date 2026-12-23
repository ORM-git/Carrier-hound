// @vitest-environment jsdom
// Owner, 14 Dec: a degraded page must say which fallback it is. The deadline fallback is not a widened search,
// it is an unranked page, and it must say so and offer the retry. Owner, 16 Dec: it may not say a field is missing
// unless it is - the deadline answer scores every card it serves and carries salary for a Pro reader.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FeedDegradedNotice from "@/components/jobs/FeedDegradedNotice";

afterEach(cleanup);

describe("the line above a degraded list", () => {
  it("tells a reader with no scorable resume that the score needs a resume, not that the clock ran out", () => {
    // Owner walk, 19 Dec: the deadline page for that reader said "could not be ranked in time" above cards that
    // said "Upload your resume to get the score". Nothing on that page was rankable, so the ranking story was
    // false and the card's sentence was the true one.
    render(<FeedDegradedNotice reason="deadline-fallback" needsResume onRetry={() => {}} />);

    const text = screen.getByTestId("feed-degraded-deadline").textContent || "";
    expect(text).toMatch(/match score needs your resume/i);
    expect(text).not.toMatch(/ranked in time/i);
    expect(screen.getByTestId("feed-degraded-retry")).toBeTruthy();
  });

  it("claims no timeout while the resume read is still landing", () => {
    // Owner walk, 22 Dec: a reader with no resume at all was told the list "could not be ranked in time", a claim
    // about the clock that the page never measured. Until the presence read lands the page does not know whether
    // this reader could have been ranked, so it says the one thing true either way and keeps the retry.
    render(<FeedDegradedNotice reason="deadline-fallback" resumeUnknown onRetry={() => {}} />);

    const text = screen.getByTestId("feed-degraded-deadline").textContent || "";
    expect(text).not.toMatch(/ranked in time/i);
    expect(text).toMatch(/newest jobs rather than your ranked matches/i);
    expect(screen.getByTestId("feed-degraded-retry")).toBeTruthy();
  });

  it("names the unranked fallback and offers a retry", () => {
    const onRetry = vi.fn();
    render(<FeedDegradedNotice reason="deadline-fallback" onRetry={onRetry} />);

    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/could not be ranked in time/i);
    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/recent jobs instead/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("never claims a score or a salary is missing on the deadline page, because neither is", () => {
    // Owner, 16 Dec, the pin: the deadline answer stamps a score on every row it serves (route.test.ts counts them)
    // and a Pro reader's rows carry salary on the same page. The sentence this replaces said "Scores and salary are
    // missing on this page" over cards that had both, which is a false statement about our own output. If a later
    // change takes either away, the page may say so again - but only with a sentence that is true.
    render(<FeedDegradedNotice reason="deadline-fallback" />);
    const text = screen.getByTestId("feed-degraded-deadline").textContent || "";
    expect(text).not.toMatch(/score/i);
    expect(text).not.toMatch(/salary/i);
    expect(text).not.toMatch(/missing/i);
  });

  it("keeps the widened-set sentence for the pool fallback, when the rows say they are wider", () => {
    // 23 Dec: the sentence is now the rows' claim, not the reason's. This reason can still make it - it is the one that
    // gives the filters up - but only when the page's own signal says the displayed rows are wider.
    render(<FeedDegradedNotice reason="pool-timeout-fallback" wider onRetry={() => {}} />);

    expect(screen.getByTestId("feed-degraded-wider").textContent).toMatch(/wider than your filters/i);
    expect(screen.queryByTestId("feed-degraded-deadline")).toBeNull();
  });

  it("says the widened sentence when the server gave no reason and the rows are wider", () => {
    render(<FeedDegradedNotice reason={null} wider />);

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

describe("the line above a page the server narrowed to a time window", () => {
  // Owner, 16 Dec, via main: the route computes the window and the page threw it away, so a list that stopped early
  // for a time cut read as a list that simply ends. The sentence carries the number the server sent, in plain words.
  it("says which range it is showing, with the number", () => {
    render(<FeedDegradedNotice reason={null} windowDays={30} />);

    const text = screen.getByTestId("feed-degraded-window").textContent || "";
    expect(text).toMatch(/last 30 days/i);
    // A windowed search page kept every filter and narrowed the time range; it is not a wider list.
    expect(text).not.toMatch(/wider than your filters/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
  });

  it("says one day, not one days", () => {
    render(<FeedDegradedNotice reason={null} windowDays={1} />);

    expect(screen.getByTestId("feed-degraded-window").textContent).toMatch(/last 1 day\b/i);
  });

  it("says both things when the cheap wider pool was also narrowed: wider filters AND a shorter window", () => {
    // Restated 20 Dec: this case is the cheap corpus-wide fallback (pool-timeout-fallback), which is the one that
    // really did give the filters up. The plain pool keeps them and says so in its own words - see the cell below.
    render(<FeedDegradedNotice reason="pool-timeout-fallback" wider windowDays={7} />);

    expect(screen.getByTestId("feed-degraded-wider").textContent).toMatch(/wider than your filters/i);
    expect(screen.getByTestId("feed-degraded-window").textContent).toMatch(/last 7 days/i);
  });

  it("the plain pool says the list is not ranked, never that the filters gave way", () => {
    // Main, 20 Dec: the plain pool carries the reader's unchanged filters (route.ts), so the only thing missing is the
    // ranking. "Wider than your filters" would be false here, and no notice has ever rendered for this reason, so this
    // sentence is new rather than a rewrite of a pinned one.
    const onRetry = vi.fn();
    render(<FeedDegradedNotice reason="pool-timeout" windowDays={7} onRetry={onRetry} />);

    expect(screen.getByTestId("feed-degraded-pool").textContent).toMatch(/isn.t ranked right now/i);
    expect(screen.getByTestId("feed-degraded-pool").textContent).toMatch(/order may look off/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    expect(screen.getByTestId("feed-degraded-window").textContent).toMatch(/last 7 days/i);
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("claims no window on a page the server never narrowed", () => {
    render(<FeedDegradedNotice reason="deadline-fallback" />);

    expect(screen.queryByTestId("feed-degraded-window")).toBeNull();
  });
});

/* 23 Dec, mobile walk: the notice said "Search is slow right now, so this list is wider than your filters" over 52
   cards that all matched the Part-time filter the reader had applied. The cause was a missing branch: `service.ts`
   lists `pool-timeout-fallback` in NOTICE_DEGRADED_REASONS, so that reason raises this notice, and the component had no
   sentence for it - it fell through to the one branch that claims widening. These cells pin a sentence per reason and
   the rule that the widening claim belongs to the rows, not to the reason. */
import { NOTICE_DEGRADED_REASONS } from "@/lib/jobs/service";

describe("every reason that raises the notice has its own sentence (23 Dec)", () => {
  // One testid per reason. A reason added to NOTICE_DEGRADED_REASONS without a sentence fails the coverage cell below
  // rather than borrowing the last branch, which is exactly how the false widening claim reached a reader.
  const OWN_SENTENCE: Record<string, string> = {
    "deadline-fallback": "feed-degraded-deadline",
    "pool-timeout": "feed-degraded-pool",
    "pool-timeout-fallback": "feed-degraded-pool-fallback",
  };

  it("covers every reason the service says raises the notice", () => {
    expect(Object.keys(OWN_SENTENCE).sort()).toEqual([...NOTICE_DEGRADED_REASONS].sort());
  });

  it("the pool-timeout-fallback reason says what happened instead of claiming a wider list", () => {
    render(<FeedDegradedNotice reason="pool-timeout-fallback" onRetry={() => {}} />);
    const text = screen.getByTestId("feed-degraded-pool-fallback").textContent || "";
    expect(text).toMatch(/built from the newest jobs/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    expect(screen.getByTestId("feed-degraded-retry")).toBeTruthy();
  });

  it.each([...NOTICE_DEGRADED_REASONS])("reason %s prints its own sentence and no widening claim", (reason) => {
    render(<FeedDegradedNotice reason={reason} />);
    expect(screen.getByTestId(OWN_SENTENCE[reason]), `${reason} has no sentence of its own`).toBeTruthy();
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    cleanup();
  });

  it("an unknown reason does not claim widening when the rows are not wider", () => {
    render(<FeedDegradedNotice reason="some-future-reason" />);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    expect(screen.getByTestId("feed-degraded-generic").textContent).toMatch(/may not be ranked/i);
  });

  it("claims widening only when the page says the rows are wider", () => {
    // The page reads this from the rows themselves: a fallback row carries no provenance, which is how the reader's
    // filters were dropped. The reason that raised the notice is not that signal.
    render(<FeedDegradedNotice reason="some-future-reason" wider />);
    expect(screen.getByText(/wider than your filters/i)).toBeTruthy();
    expect(screen.queryByTestId("feed-degraded-generic")).toBeNull();
  });
});
