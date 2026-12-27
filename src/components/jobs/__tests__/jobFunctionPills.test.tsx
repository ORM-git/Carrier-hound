// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * The job-function control on the filter sheets (24 Dec 2026): a two-pane flyout where the LEFT column is the
 * category list and only switches the right pane, a SECTION is a label with its pills under it, and the PILL is the
 * only selectable unit. The one-level list that shipped on 9 Dec is what renders everywhere else - the filter bar and
 * the demo's category step - and that case is asserted here too, so the two surfaces cannot quietly become one.
 */

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return { ...real, phCapture: ph.phCapture };
});

const catalog = vi.hoisted(() => ({
  state: { categories: [] as unknown[], loading: false, enabled: false },
}));
vi.mock("../useJobFunctionCatalog", () => ({ useJobFunctionCatalog: () => catalog.state }));

const categoryCatalog = vi.hoisted(() => ({
  state: { options: [] as unknown[], loading: false, degraded: false, approximate: false },
}));
vi.mock("../useCategoryCatalog", () => ({ useCategoryCatalog: () => categoryCatalog.state }));

import JobFunctionPicker from "../JobFunctionPicker";

const tree = [
  {
    category: "Logistics/Supply Chain",
    jobs: 1200,
    sections: [
      {
        section: "Logistics Operations",
        jobs: 900,
        pills: [
          { pill: "Warehouse Manager", jobs: 400 },
          { pill: "Logistics Manager", jobs: 300 },
        ],
      },
      // A section with no pills: Jobright has no pill for most roles, so the heading still stands on its own.
      { section: "Procurement and Facilities", jobs: 300, pills: [] },
    ],
  },
  {
    category: "Healthcare",
    jobs: 500,
    sections: [{ section: "Clinical & Regulatory", jobs: 500, pills: [{ pill: "Clinical Research Associate", jobs: 500 }] }],
  },
];

const openFlyout = async (onSelect = vi.fn()) => {
  render(<JobFunctionPicker value="" onChange={() => {}} surface="sheet" onSelect={onSelect} />);
  fireEvent.click(await screen.findByTestId("job-function-field-trigger"));
  await screen.findByTestId("job-function-flyout");
  return { onSelect };
};

beforeEach(() => {
  catalog.state = { categories: tree, loading: false, enabled: true };
  categoryCatalog.state = { options: [{ id: "engineering", label: "Engineering", count: 10 }], loading: false, degraded: false, approximate: false };
  ph.phCapture.mockReset();
});
afterEach(cleanup);

describe("JobFunctionPicker job function flyout", () => {
  it("renders the one-level list when the route says the flag is off", () => {
    catalog.state = { categories: [], loading: false, enabled: false };
    render(<JobFunctionPicker value="" onChange={() => {}} surface="sheet" onSelect={() => {}} />);
    expect(screen.getByRole("option", { name: /Engineering/ })).toBeTruthy();
    expect(screen.queryByTestId("job-function-field-trigger")).toBeNull();
  });

  it("keeps the one-level list on every surface that is not the sheet, even with the tree on", () => {
    // The gate that stops one caller's new behaviour changing the filter bar and the demo's category step.
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={() => {}} />);
    expect(screen.getByRole("option", { name: /Engineering/ })).toBeTruthy();
    expect(screen.queryByTestId("job-function-field-trigger")).toBeNull();
  });

  it("opens on the first category's sections and pills, with no expander in between", async () => {
    await openFlyout();
    expect(screen.getByText("Logistics Operations")).toBeTruthy();
    expect(screen.getByText("Warehouse Manager")).toBeTruthy();
    expect(screen.getByText("Logistics Manager")).toBeTruthy();
    // A section heading is a label: it has no control of its own.
    expect(screen.queryByLabelText(/^Expand Logistics Operations$/)).toBeNull();
  });

  it("a category only switches the right pane: it selects nothing", async () => {
    const { onSelect } = await openFlyout();
    fireEvent.click(screen.getByRole("option", { name: "Healthcare" }));
    expect(screen.getByText("Clinical Research Associate")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("carries the pill alone when it is picked and confirmed", async () => {
    const { onSelect } = await openFlyout();
    fireEvent.click(screen.getByRole("button", { name: "Warehouse Manager" }));
    fireEvent.click(screen.getByTestId("job-function-confirm"));
    expect(onSelect).toHaveBeenCalledWith({ category: "", section: "", pill: "Warehouse Manager" });
  });

  it("a section with no pills shows its heading and offers nothing to press", async () => {
    await openFlyout();
    expect(screen.getByText("Procurement and Facilities")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Procurement and Facilities" })).toBeNull();
  });

  it("a search lists the matching pills across categories with their path", async () => {
    await openFlyout();
    fireEvent.change(screen.getByLabelText("Search job functions"), { target: { value: "warehouse" } });
    expect(screen.getByText("Warehouse Manager")).toBeTruthy();
    expect(screen.getByText("Logistics/Supply Chain > Logistics Operations")).toBeTruthy();
    // A section that matched neither by name nor by pill is not shown empty.
    expect(screen.queryByText("Procurement and Facilities")).toBeNull();
  });

  it("a search matches function names, not section names", async () => {
    await openFlyout();
    fireEvent.change(screen.getByLabelText("Search job functions"), { target: { value: "logistics operations" } });
    // The flat list is the functions the reader can pick; a section name alone is not one of them.
    expect(screen.getByText("No matching job functions.")).toBeTruthy();
    expect(screen.queryByText("Warehouse Manager")).toBeNull();
  });

  it("does not render the flyout without an onSelect handler", () => {
    render(<JobFunctionPicker value="" onChange={() => {}} surface="sheet" />);
    expect(screen.queryByTestId("job-function-field-trigger")).toBeNull();
    expect(screen.getByRole("option", { name: /Engineering/ })).toBeTruthy();
  });
});
