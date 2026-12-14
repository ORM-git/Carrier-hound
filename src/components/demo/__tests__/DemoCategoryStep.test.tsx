// @vitest-environment jsdom
// Owner, 14 Dec: demo step 1 is a plain category list - category only, no pills, no other filters on that step.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const catalog = vi.hoisted(() => ({
  state: {
    options: [] as Array<{ id: string; label: string; count: number }>,
    loading: false,
    degraded: false,
    approximate: false,
  },
}));

vi.mock("@/components/jobs/useCategoryCatalog", () => ({
  useCategoryCatalog: () => catalog.state,
}));

import DemoCategoryStep from "../DemoCategoryStep";

beforeEach(() => {
  catalog.state = { options: [], loading: false, degraded: false, approximate: false };
});

afterEach(cleanup);

describe("the demo's first step", () => {
  it("lists every category the data has, one plain row each", () => {
    catalog.state = {
      options: [
        { id: "engineering", label: "Engineering", count: 4210 },
        { id: "marketing", label: "Marketing & Growth", count: 1 },
      ],
      loading: false,
      degraded: false,
      approximate: false,
    };
    render(<DemoCategoryStep onPick={() => {}} />);

    const rows = screen.getAllByTestId("demo-category-option");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Engineering");
    expect(rows[0].textContent).toContain("4,210 jobs");
    expect(rows[1].textContent).toContain("Marketing & Growth");
    // One job is "job", not "jobs".
    expect(rows[1].textContent).toContain("1 job");
  });

  it("offers the category and nothing else - no pills, no filter controls", () => {
    catalog.state = {
      options: [{ id: "engineering", label: "Engineering", count: 12 }],
      loading: false,
      degraded: false,
      approximate: false,
    };
    render(<DemoCategoryStep onPick={() => {}} />);

    const step = screen.getByTestId("demo-category-step");
    expect(step.querySelectorAll("select")).toHaveLength(0);
    expect(step.querySelectorAll("input")).toHaveLength(0);
    // A pill is a rounded-full chip; the rows are full-width list rows.
    expect(step.querySelectorAll(".rounded-full")).toHaveLength(0);
    expect(step.querySelectorAll("[data-testid='demo-category-option']")).toHaveLength(1);
  });

  // Card lane render, 14 Dec: three labels wrapped to two lines at 390 and those rows stood 71px against 58px.
  it("keeps every row one line and the same height", () => {
    catalog.state = {
      options: [
        { id: "sales", label: "Sales & Business Development", count: 3 },
        { id: "construction-trades", label: "Construction & Skilled Trades", count: 2 },
      ],
      loading: false,
      degraded: false,
      approximate: false,
    };
    render(<DemoCategoryStep onPick={() => {}} />);

    for (const row of screen.getAllByTestId("demo-category-option")) {
      // One fixed height for every row, and the label is the part that gives way, not the count.
      expect(row.className).toContain("h-[58px]");
      const label = row.firstElementChild as HTMLElement;
      expect(label.className).toContain("truncate");
      expect(label.className).toContain("min-w-0");
      const count = row.lastElementChild as HTMLElement;
      expect(count.className).toContain("shrink-0");
      expect(count.className).toContain("whitespace-nowrap");
    }
  });

  it("hands the picked category to the funnel", () => {
    const onPick = vi.fn();
    catalog.state = {
      options: [
        { id: "engineering", label: "Engineering", count: 9 },
        { id: "data", label: "Data", count: 4 },
      ],
      loading: false,
      degraded: false,
      approximate: false,
    };
    render(<DemoCategoryStep onPick={onPick} />);

    fireEvent.click(screen.getAllByTestId("demo-category-option")[1]);
    expect(onPick).toHaveBeenCalledWith("data");
  });

  it("says so, with a way forward, when the catalog cannot be read", () => {
    catalog.state = { options: [], loading: false, degraded: true, approximate: false };
    render(<DemoCategoryStep onPick={() => {}} />);

    expect(screen.getByTestId("demo-category-degraded").textContent).toContain("could not load the categories");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryAllByTestId("demo-category-option")).toHaveLength(0);
  });

  it("shows placeholder rows while the catalog loads", () => {
    catalog.state = { options: [], loading: true, degraded: false, approximate: false };
    render(<DemoCategoryStep onPick={() => {}} />);
    expect(screen.queryAllByTestId("demo-category-option")).toHaveLength(0);
    expect(screen.getByTestId("demo-category-list").children.length).toBeGreaterThan(0);
  });
});
