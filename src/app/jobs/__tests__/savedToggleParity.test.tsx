// @vitest-environment jsdom
/**
 * The contract this change claims: every filter surface submits the same filters from the same state and the same
 * tap. QA caught the first version submitting different values from the phone sheet and the laptop bar, because one
 * built the new selection from the saved value and the other did not. Source greps cannot see that, so this drives
 * all four surfaces the reader can reach at each width and compares what each one submits.
 *
 * The shared answer is the saved value plus the tap, because that is what the controls show: the saved job type is
 * ticked before the tap and both are ticked after it. Submitting the tap alone would contradict the checkbox.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import JobFilterBar, { type JobFilterValues } from "@/components/jobs/JobFilterBar";
import PhoneVideoFilters from "@/components/jobs/PhoneVideoFilters";
import AllFiltersDrawer from "@/components/jobs/AllFiltersDrawer";
import MobileFilterSheet from "@/components/jobs/MobileFilterSheet";

// The repo's jsdom tests put React on the global for the JSX transform the test config uses.
(globalThis as unknown as { React: typeof React }).React = React;

const EMPTY: JobFilterValues = {
  countryCode: "",
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "",
  experience: "",
  salaryMin: "",
  sourceType: "",
  company: "",
  excludedTitles: [],
  includedCompanies: [],
  excludedCompanies: [],
  hidden: false,
  sort: "match",
};

const saved = { jobType: "full-time" };

function submitted(calls: Array<[Partial<JobFilterValues>]>): string {
  const last = calls.at(-1)?.[0];
  expect(last, "the surface submitted nothing").toBeTruthy();
  return String(last!.jobType ?? "");
}

const surfaces: Array<[string, () => string]> = [
  [
    "laptop bar popover",
    () => {
      const onChange = vi.fn();
      render(
        <JobFilterBar
          filters={EMPTY}
          onChange={onChange}
          onClearAll={() => {}}
          activeCount={0}
          hiddenCount={0}
          onOpenAllFilters={() => {}}
          onOpenMobileFilters={() => {}}
          isMobileFiltersOpen={false}
          mobileFiltersTriggerRef={{ current: null }}
          hasConfirmedResume
          savedDisplay={saved}
        />
      );
      fireEvent.click(screen.getByLabelText(/Job type filter/));
      fireEvent.click(screen.getByLabelText("Contract"));
      fireEvent.click(screen.getByText("Confirm"));
      const value = submitted(onChange.mock.calls as Array<[Partial<JobFilterValues>]>);
      cleanup();
      return value;
    },
  ],
  [
    "laptop All Filters drawer",
    () => {
      const onApply = vi.fn();
      render(
        <AllFiltersDrawer
          isOpen
          onClose={() => {}}
          filters={EMPTY}
          onApply={onApply}
          onResetAll={() => {}}
          activeCount={0}
          savedDisplay={saved}
        />
      );
      fireEvent.click(screen.getByLabelText("Contract"));
      fireEvent.click(screen.getByText("Confirm"));
      const value = submitted(onApply.mock.calls as Array<[Partial<JobFilterValues>]>);
      cleanup();
      return value;
    },
  ],
  [
    "tablet sheet",
    () => {
      const onApply = vi.fn();
      render(
        <MobileFilterSheet
          isOpen
          onClose={() => {}}
          filters={EMPTY}
          onApply={onApply}
          onResetAll={() => {}}
          activeCount={0}
          hiddenCount={0}
          savedDisplay={saved}
        />
      );
      fireEvent.click(screen.getByLabelText("Contract"));
      fireEvent.click(screen.getByText("Apply"));
      const value = submitted(onApply.mock.calls as Array<[Partial<JobFilterValues>]>);
      cleanup();
      return value;
    },
  ],
  [
    "phone sheet",
    () => {
      const onApply = vi.fn();
      render(
        <PhoneVideoFilters isOpen onClose={() => {}} filters={EMPTY} onApply={onApply} savedDisplay={saved} />
      );
      fireEvent.click(screen.getByText("Basic Job Criteria"));
      fireEvent.click(screen.getByLabelText("Contract"));
      fireEvent.click(screen.getByText("Update"));
      const value = submitted(onApply.mock.calls as Array<[Partial<JobFilterValues>]>);
      cleanup();
      return value;
    },
  ],
];

describe("a saved preference plus one tap submits the same filters on every surface", () => {
  it("all four surfaces submit the same job type", () => {
    const values = surfaces.map(([name, run]) => [name, run()] as const);
    const distinct = Array.from(new Set(values.map(([, v]) => v)));
    expect(distinct, `surfaces disagreed: ${JSON.stringify(values)}`).toHaveLength(1);
  });

  it("and it is the saved value plus the tap, which is what the controls show", () => {
    for (const [name, run] of surfaces) {
      expect(run(), name).toBe("full-time, contract");
    }
  });
});
