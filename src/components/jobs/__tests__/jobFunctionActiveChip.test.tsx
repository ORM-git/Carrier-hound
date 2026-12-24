// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobFilterBar, { type JobFilterValues } from "../JobFilterBar";
import { activeFilterGroupCount } from "@/lib/jobs/activeFilterCount";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };

const renderBar = (onChange = vi.fn(), over: Partial<JobFilterValues> = {}) => {
  const filters = { ...base, ...over };
  render(
    <JobFilterBar
      filters={filters}
      onChange={onChange}
      onClearAll={vi.fn()}
      activeCount={activeFilterGroupCount(filters as any)}
      hiddenCount={0}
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
