// @vitest-environment jsdom
// Owner, 14 Dec: a degraded page must say which fallback it is. The deadline fallback is not a widened search,
// it is an unranked page, and it must say so and offer the retry. Owner, 16 Dec: it may not say a field is missing
// unless it is - the deadline answer scores every card it serves and carries salary for a Pro reader.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FeedDegradedNotice, { droppedFilterLabels } from "@/components/jobs/FeedDegradedNotice";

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
    render(<FeedDegradedNotice reason="pool-timeout-fallback" windowDays={7} />);

    expect(screen.getByTestId("feed-degraded-wider").textContent).toMatch(/wider than your filters/i);
    expect(screen.getByTestId("feed-degraded-window").textContent).toMatch(/last 7 days/i);
  });

  it("the plain pool makes no claim about the order or the filters, and carries its sentence with Try again beside it", () => {
    // Main, 20 Dec: the plain pool carries the reader's unchanged filters (route.ts), so "wider than your filters" would
    // be false here. Owner, 27 Dec (row 270): the route ranks this page, so "isn't ranked right now" is gone too.
    //
    // Re-based 29 Dec (main): this cell used to assert that `feed-degraded-wider`'s text WAS "Try again" - which is the
    // empty-sentence state this card fixes, so the cell certified the defect and stayed green for as long as it existed.
    // A notice has both a sentence and a control; this asserts both, because a cell that checks only the control is the
    // old cell under a new name.
    const onRetry = vi.fn();
    const { unmount } = render(<FeedDegradedNotice reason="pool-timeout" onRetry={onRetry} />);
    expect(screen.getByTestId("feed-degraded-pool").textContent)
      .toBe("This list came from a wider pool, so it is not sorted by your match score.");
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();

    onRetry.mockClear();
    render(<FeedDegradedNotice reason="pool-timeout" windowDays={7} onRetry={onRetry} />);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    expect(screen.getByTestId("feed-degraded-pool").textContent)
      .toBe("This list came from a wider pool, so it is not sorted by your match score.");
    expect(screen.getByTestId("feed-degraded-window").textContent).toMatch(/last 7 days/i);
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("claims no window on a page the server never narrowed", () => {
    render(<FeedDegradedNotice reason="deadline-fallback" />);

    expect(screen.queryByTestId("feed-degraded-window")).toBeNull();
  });
});

// The search route's own cuts (24 Dec). A page whose scan or rung walk ran out of budget answers 200 with rows and
// `partial: true`; the client read neither field, so the page rendered as a normal list - the shape the owner named,
// something wrong presented as right. These pin the sentence that page now carries, and that it is not the wider-set
// sentence, which is false about a page that kept every filter.
describe("a partial page says it stopped early", () => {
  it("names the budget cut without claiming the list is wider than the filters", () => {
    render(<FeedDegradedNotice reason="budget" onRetry={() => {}} />);
    const text = screen.getByTestId("feed-degraded-partial").textContent || "";
    expect(text).toMatch(/stopped at the jobs found so far/i);
    expect(text).not.toMatch(/wider than your filters/i);
  });

  it("names the ladder cut as more jobs than the page shows", () => {
    render(<FeedDegradedNotice reason="ladder" onRetry={() => {}} />);
    const text = screen.getByTestId("feed-degraded-partial").textContent || "";
    expect(text).toMatch(/may be more jobs than it shows/i);
  });

  it("keeps the retry, because a stopped page is one the reader can ask for again", () => {
    const onRetry = vi.fn();
    render(<FeedDegradedNotice reason="budget" onRetry={onRetry} />);
    fireEvent.click(screen.getByTestId("feed-degraded-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("the two sentences cover the three cuts", () => {
  it("a handler deadline shares the budget sentence: it stopped at what it had found", () => {
    render(<FeedDegradedNotice reason="deadline" onRetry={() => {}} />);
    const text = screen.getByTestId("feed-degraded-partial").textContent || "";
    expect(text).toMatch(/stopped at the jobs found so far/i);
  });
});

describe("a short fallback page does not claim breadth", () => {
  // Owner report, 26 Dec, from a screenshot of his own feed: one card under a line saying the list was "wider than
  // your filters". Measured live the same night on a cold Pro session: three cards under that sentence, while the
  // same request from the same page a second later answered 25 rows with hasNextPage true. A wider set and a
  // shorter list are both true of the fallback; the reader is looking at the list.
  it("says it stopped short when the fallback served less than a page", () => {
    render(<FeedDegradedNotice servedCount={3} pageSize={25} onRetry={() => {}} />);

    expect(screen.getByTestId("feed-degraded-short").textContent).toMatch(/stopped short/i);
    expect(screen.queryByText(/wider than your filters/i)).toBeNull();
    expect(screen.getByTestId("feed-degraded-retry")).toBeTruthy();
  });

  it("keeps the wider-set sentence when the fallback did serve a full page", () => {
    render(<FeedDegradedNotice servedCount={25} pageSize={25} onRetry={() => {}} />);

    expect(screen.queryByTestId("feed-degraded-short")).toBeNull();
    expect(screen.getByTestId("feed-degraded-wider").textContent).toMatch(/wider than your filters/i);
  });

  it("says the list is newest-first when the answer's own order says so, even with nothing degraded", () => {
    // Main, 29 Dec 2026: the route has published `order` all along and the page never read it, so an answer that was
    // healthy and simply served newest-first printed its scores under no line. Same sentence the deadline branch uses
    // for the same fact - the reader asked for matches and is looking at the newest jobs.
    render(<FeedDegradedNotice reason={null} recencyOrder onRetry={() => {}} />);

    const text = screen.getByTestId("feed-degraded-recency").textContent || "";
    expect(text).toMatch(/newest jobs rather than your ranked matches/i);
    expect(screen.getByTestId("feed-degraded-retry")).toBeTruthy();
  });

  it("keeps the reason's own sentence when a recency answer was also degraded", () => {
    // A degraded reason still wins: it knows more than the order does, and two sentences about the same list would
    // contradict each other.
    render(<FeedDegradedNotice reason="deadline-fallback" scored recencyOrder />);
    expect(screen.getByTestId("feed-degraded-deadline")).toBeTruthy();
    expect(screen.queryByTestId("feed-degraded-recency")).toBeNull();
  });
});

// Rows 356 and 444 turned out to be one sentence on this surface: the window line names the date range that gave way
// and says nothing about the seniority and work-model filters the same read dropped. The sentence that names them is
// the owner's words, so the wiring is proved here and the copy waits.
describe("the filters a response dropped, in the reader's words", () => {
  it("names the three the cheap read drops, and not the marker every widened row carries", () => {
    // The served build's own list: ["Level","Work model","slow_search"]. `slow_search` is our machinery, not a filter
    // the reader set, so it is not one of the names a sentence lists.
    expect(droppedFilterLabels(["seniority", "work_model", "date", "slow_search"])).toEqual(["Level", "Work model", "Date posted"]);
  });

  it("names only what actually dropped, because the deadline path drops only the date window", () => {
    expect(droppedFilterLabels(["date"])).toEqual(["Date posted"]);
  });

  it("returns nothing for nothing, so a strict page cannot print an empty clause", () => {
    expect(droppedFilterLabels([])).toEqual([]);
    expect(droppedFilterLabels(null)).toEqual([]);
    expect(droppedFilterLabels(undefined)).toEqual([]);
  });

  it("changes nothing on screen until the sentence is approved", () => {
    // The prop is accepted and inert on purpose. If this cell ever fails, someone rendered the clause without the
    // owner's words - which is the one thing the boundary on this card forbids.
    render(<FeedDegradedNotice reason="deadline-fallback" windowDays={30} droppedFilters={["seniority", "work_model", "date", "slow_search"]} />);
    const text = screen.getByTestId("feed-degraded-deadline").textContent || "";
    expect(text).toMatch(/last 30 days are shown/i);
    expect(text).not.toMatch(/Level|Work model|Seniority/i);
    expect(screen.queryByTestId("feed-degraded-dropped")).toBeNull();
  });
});
