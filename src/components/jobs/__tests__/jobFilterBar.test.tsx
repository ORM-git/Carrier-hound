// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import JobFilterBar, { JobFilterValues } from "../JobFilterBar";

describe("JobFilterBar - Chip Labels and Unclipped Popovers", () => {
  const defaultFilters: JobFilterValues = {
    location: "",
    category: "",
    level: "",
    jobType: "",
    workModel: "",
    datePosted: "all",
    hidden: false,
    sort: "match",
  };

  const renderFilterBar = (
    overrideFilters?: Partial<JobFilterValues>,
    onChange = vi.fn(),
    salaryCurrency?: string | null
  ) => {
    return render(
      <JobFilterBar
        salaryCurrency={salaryCurrency}
        filters={{ ...defaultFilters, ...overrideFilters }}
        onChange={onChange}
        onClearAll={vi.fn()}
        activeCount={0}
        hiddenCount={0}
        onOpenAllFilters={vi.fn()}
        onOpenMobileFilters={vi.fn()}
        isMobileFiltersOpen={false}
        mobileFiltersTriggerRef={{ current: null }}
        hasConfirmedResume={false}
      />
    );
  };

  afterEach(() => {
    cleanup();
  });

  it("does not wrap chips inside an overflow-x-auto container that clips popovers", () => {
    const { container } = renderFilterBar();

    // The desktop filter bar container must NOT contain overflow-x-auto around the filter buttons
    const desktopFilterBar = container.querySelector(".hidden.md\\:flex");
    expect(desktopFilterBar).toBeTruthy();
    expect(desktopFilterBar?.querySelector(".overflow-x-auto")).toBeNull();
  });

  it("ensures filter chip buttons have whitespace-nowrap and shrink-0 so labels never wrap across lines", () => {
    renderFilterBar();

    const locationBtn = screen.getByLabelText(/location filter/i);
    expect(locationBtn.className).toContain("whitespace-nowrap");
    expect(locationBtn.className).toContain("shrink-0");

    const categoryBtn = screen.getByLabelText(/job category filter/i);
    expect(categoryBtn.className).toContain("whitespace-nowrap");
    expect(categoryBtn.className).toContain("shrink-0");

    const levelBtn = screen.getByLabelText(/level filter/i);
    expect(levelBtn.className).toContain("whitespace-nowrap");
    expect(levelBtn.className).toContain("shrink-0");

    const dateBtn = screen.getByLabelText(/date posted filter/i);
    expect(dateBtn.className).toContain("whitespace-nowrap");
    expect(dateBtn.className).toContain("shrink-0");
  });

  it("visibly opens the Location filter popover on click with accessible dialog semantics", () => {
    renderFilterBar();

    const locationBtn = screen.getByLabelText(/location filter/i);
    expect(screen.queryByRole("dialog", { name: /filter by location/i })).toBeNull();

    fireEvent.click(locationBtn);
    expect(screen.getByRole("dialog", { name: /filter by location/i })).toBeInTheDocument();
  });

  it("suggests Bengaluru and does not apply the prefix Bengal", () => {
    const onChange = vi.fn();
    renderFilterBar(undefined, onChange);
    fireEvent.click(screen.getByLabelText(/location filter/i));
    const dialog = within(screen.getByRole("dialog", { name: "Filter by Location" }));
    const input = dialog.getByRole("textbox", { name: "Search city or area" });
    fireEvent.change(input, { target: { value: "Bengal" } });
    const confirm = dialog.getByRole("button", { name: "Confirm" });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Bengaluru (IN)" }));
    expect(input).toHaveValue("Bengaluru");
    expect(confirm).not.toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(onChange).toHaveBeenCalledWith({ countryCode: "", location: "Bengaluru" });
  });

  it("keeps free text available for places outside the suggestion list", () => {
    const onChange = vi.fn();
    renderFilterBar(undefined, onChange);
    fireEvent.click(screen.getByLabelText(/location filter/i));
    const dialog = within(screen.getByRole("dialog", { name: "Filter by Location" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Search city or area" }), { target: { value: "Bhubaneswar" } });
    expect(dialog.queryByRole("group", { name: "City suggestions" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
    expect(onChange).toHaveBeenCalledWith({ countryCode: "", location: "Bhubaneswar" });
  });

  it("visibly opens the Job Category filter popover on click", () => {
    renderFilterBar();

    const categoryBtn = screen.getByLabelText(/job category filter/i);
    fireEvent.click(categoryBtn);
    expect(screen.getByRole("dialog", { name: /filter by job category/i })).toBeInTheDocument();
  });

  it("visibly opens the Level filter popover on click", () => {
    renderFilterBar();

    const levelBtn = screen.getByLabelText(/level filter/i);
    fireEvent.click(levelBtn);
    expect(screen.getByRole("dialog", { name: /filter by experience level/i })).toBeInTheDocument();
  });

  it("visibly opens the Date Posted filter popover on click", () => {
    renderFilterBar();

    const dateBtn = screen.getByLabelText(/date posted filter/i);
    fireEvent.click(dateBtn);
    expect(screen.getByRole("dialog", { name: /filter by date posted/i })).toBeInTheDocument();
  });

  it("visibly opens the Job Type filter popover on click", () => {
    renderFilterBar();

    const jobTypeBtn = screen.getByLabelText(/job type filter/i);
    fireEvent.click(jobTypeBtn);
    expect(screen.getByRole("dialog", { name: /filter by job type/i })).toBeInTheDocument();
  });

  it("visibly opens the Work Model filter popover on click", () => {
    renderFilterBar();

    const workModelBtn = screen.getByLabelText(/work model filter/i);
    fireEvent.click(workModelBtn);
    expect(screen.getByRole("dialog", { name: /filter by work model/i })).toBeInTheDocument();
  });

  it("visibly opens the Years of Experience filter popover on click", () => {
    renderFilterBar();

    const expBtn = screen.getByLabelText(/experience filter/i);
    fireEvent.click(expBtn);
    expect(screen.getByRole("dialog", { name: /filter by experience/i })).toBeInTheDocument();
  });

  it("verifies two-row desktop layout structure and pinned sort", () => {
    const { container } = renderFilterBar();

    const desktopFilterBar = container.querySelector(".hidden.md\\:flex");
    expect(desktopFilterBar).toBeTruthy();

    // Row 1 container must be flex items-start justify-between without outer flex-wrap
    const row1Container = desktopFilterBar?.children[0];
    expect(row1Container?.className).toContain("flex");
    expect(row1Container?.className).toContain("items-start");
    expect(row1Container?.className).toContain("justify-between");
    expect(row1Container?.className).not.toContain("flex-wrap");

    // Primary chip container must absorb width deficits via flex-1 min-w-0 flex-wrap
    const primaryChipGroup = row1Container?.children[0];
    expect(primaryChipGroup?.className).toContain("flex-1");
    expect(primaryChipGroup?.className).toContain("min-w-0");
    expect(primaryChipGroup?.className).toContain("flex-wrap");

    // Sort control must be pinned with shrink-0
    const sortContainer = row1Container?.children[1];
    expect(sortContainer?.className).toContain("shrink-0");

    // Row 2 container must be flex flex-wrap items-center
    const row2Container = desktopFilterBar?.children[1];
    expect(row2Container?.className).toContain("flex");
    expect(row2Container?.className).toContain("flex-wrap");
    expect(row2Container?.className).toContain("items-center");

    // Secondary filters (min salary, source, company) have responsive chip classes
    const salaryChip = row2Container?.querySelector(".chip-salary");
    expect(salaryChip).toBeTruthy();
  });

  it("ensures active chips retain chip-active class so they stay visible at constrained viewports", () => {
    const { container } = renderFilterBar({ salaryMin: "50000", company: "Google" });

    const desktopFilterBar = container.querySelector(".hidden.md\\:flex");
    const salaryChip = desktopFilterBar?.querySelector(".chip-salary");
    expect(salaryChip?.className).toContain("chip-active");

    const companyChip = desktopFilterBar?.querySelector(".chip-company");
    expect(companyChip?.className).toContain("chip-active");
  });

  it("visibly opens the Sort dropdown on click", () => {
    renderFilterBar();

    const sortBtns = screen.getAllByLabelText(/sort by/i);
    // Desktop sort button
    fireEvent.click(sortBtns[1] || sortBtns[0]);
    expect(screen.getByText(/top matched/i)).toBeInTheDocument();
  });
});

describe("JobFilterBar - saved (onboarding) display", () => {
  const f: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };
  const mk = (filters: Partial<JobFilterValues>, savedDisplay?: Record<string, string>, onChange = vi.fn()) =>
    render(
      <JobFilterBar
        filters={{ ...f, ...filters }}
        savedDisplay={savedDisplay}
        onChange={onChange}
        onClearAll={vi.fn()}
        activeCount={0}
        hiddenCount={0}
        onOpenAllFilters={vi.fn()}
        onOpenMobileFilters={vi.fn()}
        isMobileFiltersOpen={false}
        mobileFiltersTriggerRef={{ current: null }}
        hasConfirmedResume={false}
      />
    );
  afterEach(() => cleanup());

  it("shows saved choices as selected and marked, without an active pill", () => {
    mk({}, { jobType: "full-time,contract", workModel: "remote", countryCode: "IN" });
    const jt = screen.getByLabelText(/job type filter/i);
    expect(jt.getAttribute("data-saved-preference")).toBe("true");
    expect(jt.textContent).toMatch(/Full-time/i);
    expect(jt.textContent).toMatch(/\(\+1\)/);
    expect(screen.queryByText(/Clear all/i)).toBeNull();
  });
  it("lets an explicit filter win over the saved value", () => {
    mk({ jobType: "internship" }, { jobType: "full-time" });
    const jt = screen.getByLabelText(/job type filter/i);
    expect(jt.getAttribute("data-saved-preference")).toBeNull();
    expect(jt.textContent).toMatch(/Internship/i);
    expect(jt.textContent).not.toMatch(/Full-time/i);
  });
  it("is unmarked with no saved display", () => {
    mk({});
    expect(screen.getByLabelText(/job type filter/i).getAttribute("data-saved-preference")).toBeNull();
  });
  it("explicit location wins over the saved country: shown, unmarked, and Confirm submits only the location", () => {
    const onChange = vi.fn();
    mk({ location: "Boston" }, { countryCode: "IN" }, onChange);
    const btn = screen.getByLabelText(/location filter/i);
    expect(btn.getAttribute("aria-label")).toContain("Boston");
    expect(btn.getAttribute("aria-label")).not.toContain("IN");
    expect(btn.getAttribute("data-saved-preference")).toBeNull();
    fireEvent.click(btn);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const patch = onChange.mock.calls[0][0];
    expect(patch.location).toBe("Boston");
    expect(patch.countryCode || "").toBe("");
  });

  it("saved country still shows when there is no explicit location or country", () => {
    mk({}, { countryCode: "IN" });
    const btn = screen.getByLabelText(/location filter/i);
    expect(btn.getAttribute("aria-label")).toContain("IN");
    expect(btn.getAttribute("data-saved-preference")).toBe("true");
  });
  it("independent (QA 867): explicit location must override saved country through confirm", () => {
    const onChange = vi.fn();
    mk({ location: "Boston" }, { countryCode: "IN" }, onChange);
    fireEvent.click(screen.getByLabelText(/location filter/i));
    fireEvent.click(screen.getByText("Confirm"));
    expect(onChange.mock.calls[0][0]).toMatchObject({ countryCode: "", location: "Boston" });
  });
});

// Rows 196 and 179: the Active filter chip printed dollars for every floor. The request sends the floor with its
// currency (salaryMin=1200000, salaryMinCurrency=INR), so the chip has to name the same number in the same currency -
// the cell reds if the chip goes back to a hardcoded "$<n>k+".
describe("the Min Salary chip names the floor in the request's currency (rows 196, 179)", () => {
  // The control's own button prints the same phrase, so read every node and require the chip among them.
  const chipTexts = () => screen.getAllByText(/^Min Salary:/).map((n) => n.textContent);

  it("prints a rupee floor in rupees", () => {
    render(
      <JobFilterBar
        salaryCurrency="INR"
        filters={{ location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match", salaryMin: "1200000" }}
        onChange={vi.fn()}
        onClearAll={vi.fn()}
        activeCount={1}
        hiddenCount={0}
        onOpenAllFilters={vi.fn()}
        onOpenMobileFilters={vi.fn()}
        isMobileFiltersOpen={false}
        mobileFiltersTriggerRef={{ current: null }}
        hasConfirmedResume={false}
      />
    );
    const texts = chipTexts();
    expect(texts).toContain("Min Salary: ₹12L+");
    expect(texts.join(" | ")).not.toContain("$");
  });

  it("still prints a dollar floor in dollars", () => {
    render(
      <JobFilterBar
        salaryCurrency="USD"
        filters={{ location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match", salaryMin: "250000" }}
        onChange={vi.fn()}
        onClearAll={vi.fn()}
        activeCount={1}
        hiddenCount={0}
        onOpenAllFilters={vi.fn()}
        onOpenMobileFilters={vi.fn()}
        isMobileFiltersOpen={false}
        mobileFiltersTriggerRef={{ current: null }}
        hasConfirmedResume={false}
      />
    );
    expect(chipTexts()).toContain("Min Salary: $250k+");
  });
});
