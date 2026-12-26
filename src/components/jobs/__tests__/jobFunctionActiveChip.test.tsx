// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobFilterBar, { type JobFilterValues } from "../JobFilterBar";
import { activeFilterGroupCount } from "@/lib/jobs/activeFilterCount";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", sort: "match" };

const renderBar = (onChange = vi.fn(), over: Partial<JobFilterValues> = {}) => {
  const filters = { ...base, ...over };
  render(
    <JobFilterBar
      filters={filters}
      onChange={onChange}
      onClearAll={vi.fn()}
      activeCount={activeFilterGroupCount(filters as any)}
      onOpenAllFilters={vi.fn()}
      onOpenMobileFilters={vi.fn()}
      isMobileFiltersOpen={false}
      mobileFiltersTriggerRef={{ current: null }}
      hasConfirmedResume={false}
    />
  );
  return { onChange };
};

afterEach(() => cleanup());

describe("the Active row shows a taxonomy pick", () => {
  // The bar writes jobFunctionCategory since 24 Dec 2026 and the chip row rendered only `category`, so every
  // job-function pick left the row empty: the filter applied, the request carried it, and the one surface that says
  // "these are your filters" showed nothing.
  it("renders a chip for a category pick and removes all three levels at once", () => {
    const { onChange } = renderBar(vi.fn(), { jobFunctionCategory: "Healthcare" });
    expect(screen.getByLabelText("Remove job function filter Healthcare")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove job function filter Healthcare"));
    expect(onChange).toHaveBeenCalledWith({ jobFunctionCategory: "", jobFunctionSection: "", jobFunctionPill: "" });
  });

  it("names the most specific level that is set", () => {
    renderBar(vi.fn(), { jobFunctionCategory: "Healthcare", jobFunctionSection: "Clinical & Regulatory" });
    expect(screen.getByLabelText("Remove job function filter Clinical & Regulatory")).toBeTruthy();
    cleanup();
    renderBar(vi.fn(), { jobFunctionCategory: "Healthcare", jobFunctionSection: "Clinical & Regulatory", jobFunctionPill: "Clinical Research Associate" });
    expect(screen.getByLabelText("Remove job function filter Clinical Research Associate")).toBeTruthy();
  });

  it("shows no chip when no job function is applied", () => {
    renderBar();
    expect(screen.queryByLabelText(/remove job function filter/i)).toBeNull();
  });
});

describe("several roles picked: one chip per role (26 Dec 2026)", () => {
  // The owner's own feed: jobFunctionPill=Java+Engineer%7CFull+Stack+Engineer%7CBackend+Engineer, and the chip printed
  // the packed value with its pipes. The pipe is URL packing; the chip splits it.
  const PACKED = "Java Engineer|Full Stack Engineer|Backend Engineer";

  it("renders three chips named by role, and no chip carries a pipe", () => {
    renderBar(vi.fn(), { jobFunctionPill: PACKED });
    const chips = screen.getAllByTestId("job-function-chip");
    expect(chips.map((c) => c.textContent)).toEqual(["Java Engineer", "Full Stack Engineer", "Backend Engineer"]);
    expect(chips.some((c) => (c.textContent || "").includes("|"))).toBe(false);
  });

  it("each chip's remove drops that role and keeps the others", () => {
    const { onChange } = renderBar(vi.fn(), { jobFunctionPill: PACKED });
    fireEvent.click(screen.getByLabelText("Remove job function filter Full Stack Engineer"));
    expect(onChange).toHaveBeenCalledWith({ jobFunctionPill: "Java Engineer|Backend Engineer" });
  });

  it("removing the last role clears the pick at every level", () => {
    const { onChange } = renderBar(vi.fn(), { jobFunctionPill: "Backend Engineer", jobFunctionSection: "Engineering" });
    fireEvent.click(screen.getByLabelText("Remove job function filter Backend Engineer"));
    expect(onChange).toHaveBeenCalledWith({ jobFunctionCategory: "", jobFunctionSection: "", jobFunctionPill: "" });
  });

  it("a pill name with a comma in it stays one chip", () => {
    renderBar(vi.fn(), { jobFunctionPill: "Machine Learning, Deep Learning" });
    expect(screen.getAllByTestId("job-function-chip").map((c) => c.textContent)).toEqual(["Machine Learning, Deep Learning"]);
  });
});
