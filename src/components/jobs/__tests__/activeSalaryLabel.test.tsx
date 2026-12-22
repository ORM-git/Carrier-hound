// @vitest-environment jsdom
// Row 5 fixed the Min Salary chip and the cards and left this label behind: the Active row printed a hard-coded "$" and
// a k-scale, so an INR floor of 1,200,000 read "Min Salary: $1200k+" next to a chip reading Rs 12L+. Two surfaces, two
// currencies, one filter. The label now asks the same helper the chip asks.
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import JobFilterBar, { JobFilterValues } from "../JobFilterBar";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };

function activeRow(over: Partial<JobFilterValues>, salaryCurrency?: string | null) {
  cleanup();
  render(
    <JobFilterBar filters={{ ...base, ...over }} onChange={vi.fn()} onClearAll={vi.fn()} activeCount={1} hiddenCount={0}
      onOpenAllFilters={vi.fn()} onOpenMobileFilters={vi.fn()} isMobileFiltersOpen={false} mobileFiltersTriggerRef={{ current: null }}
      hasConfirmedResume={false} {...(salaryCurrency !== undefined ? { salaryCurrency } : {})} />,
  );
  // The bar draws a desktop and a phone instance of the Active row; both must say the same thing.
  const all = screen.getAllByText(/^Min Salary: /).map((el) => el.textContent);
  expect(new Set(all).size).toBe(1);
  return all[0];
}

describe("the Active row's salary label reads in the floor's own currency", () => {
  afterEach(cleanup);

  it("an INR floor prints rupees in lakh, not dollars in thousands", () => {
    expect(activeRow({ salaryMin: "1200000" }, "INR")).toBe("Min Salary: ₹12L+");
    expect(activeRow({ salaryMin: "2000000" }, "INR")).toBe("Min Salary: ₹20L+");
  });

  it("a dollar floor still prints dollars", () => {
    expect(activeRow({ salaryMin: "120000" }, "USD")).toBe("Min Salary: $120k+");
    expect(activeRow({ salaryMin: "120000" }, null)).toBe("Min Salary: $120k+");
  });

  it("a floor with no currency anywhere prints the helper's own default, never a bare number", () => {
    const label = activeRow({ salaryMin: "80000" });
    expect(label).toBe("Min Salary: $80k+");
    expect(label).not.toMatch(/Min Salary: 80/);
  });
});
