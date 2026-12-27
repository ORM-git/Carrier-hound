// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import JobFunctionPicker, { coarseCountLabel, jobFunctionPickParam, selectionPills } from "../JobFunctionPicker";
import { parseJobFunctionNames } from "@/lib/jobs/jobFunctionFilterV3";

/**
 * The flyout's behaviour, pinned against what the reference does (owner, 24 Dec 2026): a category only switches the
 * right pane, a section is a label, the pill is the only selectable unit, picks accumulate across categories, no row
 * carries a count, and the pick list is required to confirm once the reader has changed something.
 */
const TREE = {
  ok: true,
  categories: [
    {
      category: "Software/Internet/AI",
      jobs: 100,
      sections: [
        { section: "Backend Engineering", jobs: 60, pills: [{ pill: "Backend Engineer", jobs: 40 }, { pill: "DevOps", jobs: 20 }] },
        { section: "Machine Learning & AI", jobs: 40, pills: [{ pill: "Machine Learning, Deep Learning", jobs: 40 }] },
      ],
    },
    {
      category: "Healthcare",
      jobs: 50,
      sections: [{ section: "Clinical & Regulatory", jobs: 50, pills: [{ pill: "Clinical Research Associate", jobs: 50 }] }],
    },
  ],
};

const CATALOG = { degraded: false, approximate: false, categories: [{ id: "engineering", label: "Engineering & Software", count: 1 }] };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any) => {
      const href = String(url);
      if (href.includes("/job-functions/count")) return new Response(JSON.stringify({ ok: true, count: 1234 }), { status: 200 });
      if (href.includes("/api/jobs/job-functions")) return new Response(JSON.stringify(TREE), { status: 200 });
      return new Response(JSON.stringify(CATALOG), { status: 200 });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openPicker = (onSelect = vi.fn()) => {
  render(<JobFunctionPicker value="" onChange={vi.fn()} idPrefix="af-job-category" tier="free" surface="sheet" selection={null} onSelect={onSelect} />);
  return { onSelect };
};

const openFlyout = async () => {
  await waitFor(() => expect(screen.getByTestId("af-job-category-field-trigger")).toBeTruthy());
  fireEvent.click(screen.getByTestId("af-job-category-field-trigger"));
  await waitFor(() => expect(screen.getByTestId("af-job-category-flyout")).toBeTruthy());
};

describe("the job function flyout", () => {
  it("a category only switches the right pane: it selects nothing and shows no chip", async () => {
    const { onSelect } = openPicker();
    await openFlyout();

    fireEvent.click(screen.getByRole("option", { name: "Healthcare" }));

    await waitFor(() => expect(screen.getByText("Clinical & Regulatory")).toBeTruthy());
    expect(screen.queryAllByTestId("af-job-category-chip")).toHaveLength(0);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("a section heading is a label, not a control: clicking it changes nothing", async () => {
    openPicker();
    await openFlyout();

    const heading = screen.getAllByTestId("af-job-category-section")[0];
    fireEvent.click(heading);

    expect(screen.queryAllByTestId("af-job-category-chip")).toHaveLength(0);
    expect(screen.getByTestId("af-job-category-confirm")).toBeDisabled();
  });

  it("pills from two different categories accumulate as chips carrying the name only", async () => {
    const { onSelect } = openPicker();
    await openFlyout();

    fireEvent.click(screen.getByRole("button", { name: "Backend Engineer" }));
    fireEvent.click(screen.getByRole("option", { name: "Healthcare" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Clinical Research Associate" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Clinical Research Associate" }));

    const chips = screen.getAllByTestId("af-job-category-chip").map((c) => c.textContent);
    expect(chips).toEqual(["Backend Engineer", "Clinical Research Associate"]);

    fireEvent.click(screen.getByTestId("af-job-category-confirm"));
    expect(onSelect).toHaveBeenCalledWith({ category: "", section: "", pill: "Backend Engineer|Clinical Research Associate" });
  });

  it("keeps the picks when the reader clicks away instead of pressing the flyout's Confirm", async () => {
    // The sheet's own Confirm applies the drawer's draft, so a pick that only lived inside the popover would be lost
    // by the reader who picks and then reaches straight for that button.
    const { onSelect } = openPicker();
    await openFlyout();

    fireEvent.click(screen.getByRole("button", { name: "Backend Engineer" }));
    fireEvent.mouseDown(document.body);

    expect(onSelect).toHaveBeenCalledWith({ category: "", section: "", pill: "Backend Engineer" });
  });

  it("refuses to confirm with no pills once the reader has changed something, and says why", async () => {
    openPicker();
    await openFlyout();

    fireEvent.click(screen.getByRole("button", { name: "Backend Engineer" }));
    fireEvent.click(screen.getByTestId("af-job-category-chip-remove"));

    await waitFor(() => expect(screen.getByTestId("af-job-category-required").textContent).toBe("Please select at least one job function"));
    expect(screen.getByTestId("af-job-category-confirm")).toBeDisabled();
  });

  it("shows no count on any row, and one coarse count on Confirm", async () => {
    openPicker();
    await openFlyout();

    // No row carries a number: the section heading and the pills read exactly as the taxonomy names them.
    expect(screen.queryByText(/\b100\b/)).toBeNull();
    expect(screen.queryByText(/\b40\b/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Backend Engineer" }));
    await waitFor(() => expect(screen.getByTestId("af-job-category-confirm").textContent).toBe("Confirm (1,000+)"));
  });

  it("typing lists pills across categories with their path under the name", async () => {
    openPicker();
    await openFlyout();

    fireEvent.change(screen.getByLabelText("Search job functions"), { target: { value: "machine" } });

    await waitFor(() => expect(screen.getByText("Software/Internet/AI > Machine Learning & AI")).toBeTruthy());
    expect(screen.getByText("Machine Learning, Deep Learning")).toBeTruthy();
  });
});

describe("coarse count buckets", () => {
  it("never shows an exact figure above 100", () => {
    expect(coarseCountLabel(743)).toBe("700+");
    expect(coarseCountLabel(1000)).toBe("1,000+");
    expect(coarseCountLabel(2999)).toBe("2,000+");
    expect(coarseCountLabel(45)).toBe("45");
    expect(coarseCountLabel(0)).toBe("0");
  });

  it("shows nothing when there is no number to show", () => {
    expect(coarseCountLabel(null)).toBeNull();
    expect(coarseCountLabel(undefined)).toBeNull();
    expect(coarseCountLabel(Number.NaN)).toBeNull();
  });
});

describe("the pick list survives pills that carry a comma", () => {
  it("joins with the pipe and parses back unchanged", () => {
    const picked = ["Machine Learning, Deep Learning", "Backend Engineer"];
    expect(parseJobFunctionNames(picked.join("|"))).toEqual(picked);
    expect(selectionPills({ category: "", pill: picked.join("|") })).toEqual(picked);
  });

  it("carries a single pill that contains a comma without splitting it in two", () => {
    // "Machine Learning, Deep Learning" is one pill in the taxonomy. Joined alone it would look like two values to a
    // comma parser, so the one-pick case carries the pipe too.
    const one = jobFunctionPickParam(["Machine Learning, Deep Learning"]);
    expect(one).toBe("Machine Learning, Deep Learning|");
    expect(parseJobFunctionNames(one)).toEqual(["Machine Learning, Deep Learning"]);
  });

  it("still splits an older comma-joined link", () => {
    expect(parseJobFunctionNames("Backend Engineer,DevOps")).toEqual(["Backend Engineer", "DevOps"]);
  });
});
