// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import JobFunctionPicker from "../JobFunctionPicker";

/**
 * The top bar's category-only control (owner, 24 Dec 2026): "In /jobs just keep category, no pills. For pills you would
 * have to select in All Filters. That would be better, do that."
 *
 * Two things these cells pin, and both were wrong before this mode existed:
 *  1. the list is the TAXONOMY's categories, not `GET /api/jobs/categories` - a pick has to write
 *     `job_function_category`, and the old catalog's ids are a different vocabulary;
 *  2. a pick carries the category and nothing else - no section, no pill. Those live in All Filters.
 */
const TREE = {
  ok: true,
  categories: [
    { category: "Software/Internet/AI", jobs: 100, sections: [{ section: "Backend Engineering", jobs: 60, pills: [{ pill: "Backend Engineer", jobs: 40 }] }] },
    { category: "Healthcare", jobs: 50, sections: [{ section: "Clinical & Regulatory", jobs: 50, pills: [{ pill: "Clinical Research Associate", jobs: 50 }] }] },
  ],
};

/** The legacy catalog. Its presence in the fetch list is the point: the mode must not read it for its list. */
const CATALOG = { degraded: false, approximate: false, categories: [{ id: "engineering", label: "Engineering & Software", count: 1 }] };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any) => {
      const href = String(url);
      if (href.includes("/api/jobs/job-functions")) return new Response(JSON.stringify(TREE), { status: 200 });
      return new Response(JSON.stringify(CATALOG), { status: 200 });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const renderBar = (onSelect = vi.fn(), onChange = vi.fn(), selection = { category: "", section: "", pill: "" }) =>
  render(
    <JobFunctionPicker
      value=""
      onChange={onChange}
      onSelect={onSelect}
      selection={selection}
      idPrefix="bar-job-function"
      categoryOnly
    />
  );

describe("the top bar's category-only picker", () => {
  it("lists the taxonomy's categories, not the legacy catalog's", async () => {
    renderBar();
    await waitFor(() => expect(screen.getByText("Healthcare")).toBeTruthy());
    expect(screen.getByText("Software/Internet/AI")).toBeTruthy();
    // The legacy catalog's label is nowhere: a pick from it would filter on a column the feed does not read.
    expect(screen.queryByText("Engineering & Software")).toBeNull();
  });

  it("hands over the category and nothing else - no section, no pill", async () => {
    const onSelect = vi.fn();
    renderBar(onSelect);
    await waitFor(() => expect(screen.getByText("Healthcare")).toBeTruthy());
    fireEvent.click(screen.getByText("Healthcare"));
    expect(onSelect).toHaveBeenCalledWith({ category: "Healthcare", section: "", pill: "" });
  });

  it("shows no section or pill row, so a pill cannot be reached from the top bar", async () => {
    renderBar();
    await waitFor(() => expect(screen.getByText("Healthcare")).toBeTruthy());
    expect(screen.queryByText("Backend Engineering")).toBeNull();
    expect(screen.queryByText("Clinical Research Associate")).toBeNull();
  });

  it("marks the applied category as selected and clears it on a second click", async () => {
    const onSelect = vi.fn();
    renderBar(onSelect, vi.fn(), { category: "Healthcare", section: "", pill: "" });
    await waitFor(() => expect(screen.getByRole("option", { name: "Healthcare" })).toBeTruthy());
    const option = screen.getByRole("option", { name: "Healthcare" });
    expect(option.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(option);
    // A click on the already-chosen row clears, which is the one behaviour the one-level path has always had.
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("does not fall back to the legacy catalog when the taxonomy read fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const href = String(url);
        if (href.includes("/api/jobs/job-functions")) return new Response("nope", { status: 500 });
        return new Response(JSON.stringify(CATALOG), { status: 200 });
      })
    );
    renderBar();
    // The failure is stated rather than papered over with a list from another vocabulary.
    await waitFor(() => expect(screen.getByTestId("bar-job-function-empty")).toBeTruthy());
    expect(screen.queryByText("Engineering & Software")).toBeNull();
  });
});
