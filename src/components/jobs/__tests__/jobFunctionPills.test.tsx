// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * The Jobright tree: a category opens to its sections, a section opens to its pills, and a pill selection carries
 * all three levels. The one-level list that shipped on 9 Dec is what renders when the route says the flag is off,
 * and that case is asserted here too so the two modes cannot quietly become one.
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
      // A section with no pills must not offer an expander: Jobright has no pill for most roles.
      { section: "Procurement and Facilities", jobs: 300, pills: [] },
    ],
  },
];

beforeEach(() => {
  catalog.state = { categories: tree, loading: false, enabled: true };
  categoryCatalog.state = { options: [{ id: "engineering", label: "Engineering", count: 10 }], loading: false, degraded: false, approximate: false };
  ph.phCapture.mockReset();
});
afterEach(cleanup);

describe("JobFunctionPicker job function tree", () => {
  it("renders the one-level list when the route says the flag is off", () => {
    catalog.state = { categories: [], loading: false, enabled: false };
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={() => {}} />);
    expect(screen.getByRole("option", { name: /Engineering/ })).toBeTruthy();
    expect(screen.queryByTestId("job-function-tree")).toBeNull();
  });

  it("expands a category to its sections and a section to its pills", () => {
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={() => {}} />);
    expect(screen.getByTestId("job-function-tree")).toBeTruthy();
    // Sections are collapsed until the category is opened.
    expect(screen.queryByText("Logistics Operations")).toBeNull();
    fireEvent.click(screen.getByLabelText("Expand Logistics/Supply Chain"));
    expect(screen.getByText("Logistics Operations")).toBeTruthy();
    // Pills are collapsed until the section is opened.
    expect(screen.queryByText("Warehouse Manager")).toBeNull();
    fireEvent.click(screen.getByLabelText("Expand Logistics Operations"));
    expect(screen.getByText("Warehouse Manager")).toBeTruthy();
    expect(screen.getByText("Logistics Manager")).toBeTruthy();
  });

  it("carries all three levels when a pill is picked", () => {
    const onSelect = vi.fn();
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={onSelect} />);
    fireEvent.click(screen.getByLabelText("Expand Logistics/Supply Chain"));
    fireEvent.click(screen.getByLabelText("Expand Logistics Operations"));
    fireEvent.click(screen.getByText("Warehouse Manager"));
    expect(onSelect).toHaveBeenCalledWith({
      category: "Logistics/Supply Chain",
      section: "Logistics Operations",
      pill: "Warehouse Manager",
    });
  });

  it("picking a category sends the category alone", () => {
    const onSelect = vi.fn();
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={onSelect} />);
    fireEvent.click(screen.getByText("Logistics/Supply Chain"));
    expect(onSelect).toHaveBeenCalledWith({ category: "Logistics/Supply Chain", section: null, pill: null });
  });

  it("a section with no pills offers no expander", () => {
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={() => {}} />);
    fireEvent.click(screen.getByLabelText("Expand Logistics/Supply Chain"));
    const expander = screen.getByLabelText("Expand Procurement and Facilities") as HTMLButtonElement;
    expect(expander.disabled).toBe(true);
  });

  it("a search narrows to the matching pill and its own section", () => {
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={() => {}} />);
    fireEvent.change(screen.getByLabelText("Search job functions"), { target: { value: "warehouse" } });
    // The pill matched, so its category and its section are shown open.
    expect(screen.getByText("Warehouse Manager")).toBeTruthy();
    expect(screen.getByText("Logistics Operations")).toBeTruthy();
    // A sibling section that matched neither by name nor by pill is hidden rather than shown empty.
    expect(screen.queryByText("Procurement and Facilities")).toBeNull();
  });

  it("a search that matches a section by name keeps all of its pills", () => {
    render(<JobFunctionPicker value="" onChange={() => {}} onSelect={() => {}} />);
    fireEvent.change(screen.getByLabelText("Search job functions"), { target: { value: "logistics operations" } });
    expect(screen.getByText("Warehouse Manager")).toBeTruthy();
    expect(screen.getByText("Logistics Manager")).toBeTruthy();
  });

  it("does not render the tree without an onSelect handler", () => {
    render(<JobFunctionPicker value="" onChange={() => {}} />);
    expect(screen.queryByTestId("job-function-tree")).toBeNull();
    expect(screen.getByRole("option", { name: /Engineering/ })).toBeTruthy();
  });
});
