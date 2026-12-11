// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import AllFiltersDrawer from "../AllFiltersDrawer";
import JobFilterBar from "../JobFilterBar";
import SavedPrioritiesNote from "../SavedPrioritiesNote";
import type { JobFilterValues } from "../JobFilterBar";
import { savedPrioritiesSummary } from "@/lib/preferences/savedControlDisplay";

const f: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };
afterEach(() => cleanup());

describe("saved priorities context", () => {
  it("summary names country, first type and work model with +N", () => {
    expect(savedPrioritiesSummary({ countryCode: "IN", jobType: "full-time,contract", workModel: "remote,hybrid" })).toBe("Country IN, full-time +1, Remote +1");
    expect(savedPrioritiesSummary({})).toBe("");
  });
  it("note says saved choices narrow the feed and can be removed for this search", () => {
    const onEdit = vi.fn();
    render(<SavedPrioritiesNote where="bar" summary="Country IN" onEdit={onEdit} />);
    expect(screen.getByTestId("saved-priorities-note-bar").textContent).toMatch(/narrow your feed/i);
    expect(screen.getByTestId("saved-priorities-note-bar").textContent).toMatch(/Remove a dashed one/i);
    fireEvent.click(screen.getByText("Edit saved priorities"));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
  it("a saved value is listed in the Active strip with a remove control, even with no explicit filters", () => {
    const onClearSaved = vi.fn();
    render(
      <JobFilterBar
        filters={f}
        onChange={vi.fn()}
        onClearAll={vi.fn()}
        activeCount={0}
        hiddenCount={0}
        onOpenAllFilters={vi.fn()}
        onOpenMobileFilters={vi.fn()}
        isMobileFiltersOpen={false}
        mobileFiltersTriggerRef={{ current: null }}
        hasConfirmedResume={false}
        savedDisplay={{ countryCode: "IN", jobType: "full-time,contract" }}
        onClearSaved={onClearSaved}
      />
    );
    expect(screen.getByTestId("saved-chip-countryCode").textContent).toMatch(/Country: IN/);
    expect(screen.getByTestId("saved-chip-jobType").textContent).toMatch(/Job type: Full-time, Contract/);
    // Stable, keyed hook so a page-level test can click the control without matching chip text.
    fireEvent.click(screen.getByTestId("saved-chip-clear-countryCode"));
    expect(onClearSaved).toHaveBeenCalledWith("countryCode");
  });
  it("drawer shows the context but Confirm applies the untouched strict draft (no country copied in)", () => {
    const onApply = vi.fn();
    const onEdit = vi.fn();
    render(
      <AllFiltersDrawer isOpen onClose={vi.fn()} filters={f} onApply={onApply} onResetAll={vi.fn()} activeCount={0}
        savedPriorities={{ summary: "Country IN, Remote", onEdit }} />
    );
    expect(screen.getByTestId("saved-priorities-note-drawer").textContent).toMatch(/Country IN, Remote/);
    fireEvent.click(screen.getByText("Edit saved priorities"));
    expect(onEdit).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Confirm"));
    const applied = onApply.mock.calls[0][0] as JobFilterValues;
    expect(applied.countryCode ?? "").toBe("");
    expect(applied.jobType).toBe("");
    expect(applied.workModel).toBe("");
  });
  it("drawer without saved priorities shows no note", () => {
    render(<AllFiltersDrawer isOpen onClose={vi.fn()} filters={f} onApply={vi.fn()} onResetAll={vi.fn()} activeCount={0} />);
    expect(screen.queryByTestId("saved-priorities-note-drawer")).toBeNull();
  });
});
