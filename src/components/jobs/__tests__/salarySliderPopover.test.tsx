// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import JobFilterBar, { JobFilterValues } from "../JobFilterBar";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };

function open(over?: Partial<JobFilterValues>) {
  const onChange = vi.fn();
  const { container } = render(
    <JobFilterBar filters={{ ...base, ...over }} onChange={onChange} onClearAll={vi.fn()} activeCount={0} hiddenCount={0}
      onOpenAllFilters={vi.fn()} onOpenMobileFilters={vi.fn()} isMobileFiltersOpen={false} mobileFiltersTriggerRef={{ current: null }} hasConfirmedResume={false} />,
  );
  const chip = container.querySelector(".chip-salary button") as HTMLElement;
  fireEvent.click(chip);
  return { onChange };
}

describe("Min Salary popover: slider with Open to all", () => {
  afterEach(cleanup);
  it("moving the slider confirms a USD yearly minimum", () => {
    const { onChange } = open();
    fireEvent.change(screen.getByLabelText("Minimum annual salary"), { target: { value: "120000" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ salaryMin: "120000" }));
  });
  it("Open to all clears the minimum", () => {
    const { onChange } = open({ salaryMin: "80000" });
    fireEvent.click(screen.getByRole("switch", { name: "Open to all salaries" }));
    fireEvent.click(screen.getByText("Confirm"));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ salaryMin: "" }));
  });
  it("slider runs 0 (Any) to 250k in 10k steps", () => {
    open();
    const r = screen.getByLabelText("Minimum annual salary") as HTMLInputElement;
    expect([r.min, r.max, r.step]).toEqual(["0", "250000", "10000"]);
  });
});
