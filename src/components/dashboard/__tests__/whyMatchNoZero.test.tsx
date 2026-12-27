// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { OverallMatchRing, SmallComponentRing, getMatchThresholdLabel } from "../WhyMatchPanel";

afterEach(cleanup);

/**
 * Owner, 13 Dec: the why-match rings are the third independent path to a percentage and a verdict. A computed 0 must
 * draw neither, and the label helper must not invent "Fair match" for it.
 */
describe("the why-match rings draw nothing for a computed zero", () => {
  it("the small ring draws no percentage and no verdict at 0", () => {
    const { container } = render(<SmallComponentRing score={0} label="Overall" />);
    expect(container.textContent || "").not.toMatch(/\d+%/);
    expect(screen.queryByTestId("match-ring-overall")).toBeNull();
  });

  it("the overall ring draws nothing at 0", () => {
    const { container } = render(<OverallMatchRing score={0} />);
    expect(container.textContent || "").not.toMatch(/\d+%/);
    expect(screen.queryByTestId("overall-match-ring")).toBeNull();
  });

  it("a computed positive score still draws both", () => {
    render(<SmallComponentRing score={74} label="Overall" />);
    expect(screen.getByText("74%")).toBeTruthy();
    expect(screen.getByText("Overall")).toBeTruthy();
  });

  it("the label helper has no verdict for a score that is not a computed positive", () => {
    expect(getMatchThresholdLabel(0)).toBeNull();
    expect(getMatchThresholdLabel(74)).toBe("Good match");
  });
});
