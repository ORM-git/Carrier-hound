// @vitest-environment jsdom
/**
 * Row: "A degraded answer with rows renders as a normal list" (29 Dec 2026).
 *
 * The client could only tell an answer was degraded when it carried NO rows: `isDegraded` came from a rows-free
 * fallback, and the service's notice set held four reasons while the routes write a dozen. So a search cut by its own
 * budget, a continuation that timed out, a handler deadline - rows-carrying answers, every one - rendered as the
 * reader's list with nothing said.
 *
 * Two halves are pinned here: which reasons owe the notice, and what the notice is allowed to claim for them.
 */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { raisesDegradedNotice } from "../service";
import FeedDegradedNotice from "@/components/jobs/FeedDegradedNotice";

afterEach(() => cleanup());

describe("which degraded reasons owe the reader a line", () => {
  it("(a) a rows-carrying answer cut by a timeout raises the notice, not just the four fallbacks", () => {
    for (const reason of [
      "query-timeout",
      "continuation-timeout",
      "handler-deadline",
      "wrapper-deadline",
      "deadline-read-timeout",
      "rung-unavailable",
      "deadline-fallback",
      "pool-timeout",
    ]) {
      expect(raisesDegradedNotice(reason), reason).toBe(true);
    }
  });

  it("(a) a reason about the account, or no reason at all, does not", () => {
    // The rule is about the LIST, not the reader's plan: an entitlement read that failed is not a stopped list, and an
    // answer with no reason named has nothing the notice could honestly say.
    for (const reason of ["entitlement-unknown", "", null, undefined, "something-new"]) {
      expect(raisesDegradedNotice(reason), String(reason)).toBe(false);
    }
  });
});

describe("what the line is allowed to claim for them", () => {
  it("(b) a stopped search says it stopped short - never that the list is wider than the filters", () => {
    for (const reason of ["query-timeout", "continuation-timeout", "handler-deadline", "deadline-read-timeout"]) {
      const { unmount } = render(<FeedDegradedNotice reason={reason} />);
      expect(screen.getByTestId("feed-degraded-partial"), reason).toBeTruthy();
      // The default sentence is the false one for these: a list that stopped early is narrower, not wider.
      expect(screen.queryByText(/wider than your filters/i), reason).toBeNull();
      unmount();
    }
  });

  it("(b) the ladder keeps its own sentence, which is the same fact said about the ladder", () => {
    render(<FeedDegradedNotice reason="ladder" />);
    expect(screen.getByTestId("feed-degraded-partial").textContent).toMatch(/stopped early/i);
  });
});
