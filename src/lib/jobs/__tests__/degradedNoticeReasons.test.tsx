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
import { NOTICE_DEGRADED_REASONS, raisesDegradedNotice } from "../service";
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

describe("the set and the sentences cannot drift apart", () => {
  /** The reasons whose truth IS "wider than your filters": a pool fallback serves the reader's filters from a wider pool. */
  const WIDER_IS_TRUE = new Set(["pool-timeout-fallback", "lean-text-skip"]);
  const DEFAULT_SENTENCE = /wider than your filters/i;

  it("(c) every reason in the notice set reaches a sentence that is true for it", () => {
    // Not a list-equality assertion - that breaks every time a reason is added. This renders each member and fails if it
    // falls through to the default sentence without being one of the reasons the default is true of. So a reason added
    // to the set and not to a branch reds here, which is this card's bug wearing the opposite mask: the reader told the
    // list is wider when the truth is that it stopped short.
    for (const reason of NOTICE_DEGRADED_REASONS) {
      const { unmount, container } = render(<FeedDegradedNotice reason={reason} />);
      const text = (container.textContent ?? "").trim();
      // Two assertions, and the first is the one that was missing: a notice with NO sentence passed the not-the-default
      // test for as long as it existed, which is how `pool-timeout` shipped a window and a Try again with nothing
      // explaining them. An assertion that an absent thing is absent passes for an empty render.
      expect(text, `${reason} must say something`).not.toBe("");
      if (WIDER_IS_TRUE.has(reason)) {
        expect(text, `${reason} may say it is wider`).toMatch(DEFAULT_SENTENCE);
      } else {
        expect(text, `${reason} must not take the default sentence`).not.toMatch(DEFAULT_SENTENCE);
      }
      unmount();
    }
  });
});

describe("pool-timeout says what happened", () => {
  it("names the wider pool and the score the reader can see, and offers the retry beside it", () => {
    render(<FeedDegradedNotice reason="pool-timeout" onRetry={() => {}} />);
    const line = screen.getByTestId("feed-degraded-pool").textContent ?? "";
    expect(line).toBe("This list came from a wider pool, so it is not sorted by your match score.");
    expect(screen.getByTestId("feed-degraded-retry")).toBeTruthy();
    // Not the default: that sentence is about the reader's FILTERS, and this fallback kept every one of them.
    expect(line).not.toMatch(/wider than your filters/i);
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
