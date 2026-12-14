// @vitest-environment jsdom
// Owner bar, 14 Dec: no surface may sit in a loading state indefinitely. These pin the two control-level settle
// bounds: a capability read and a category read that never answer stop saying "checking"/"loading" and settle on
// the unavailable sentence the control already owns. Delete the settle flag and each case goes back to waiting.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const catalog = vi.hoisted(() => ({ state: { options: [], loading: true, degraded: false } as any }));
vi.mock("../useCategoryCatalog", () => ({ useCategoryCatalog: () => catalog.state }));

import JobFunctionPicker from "@/components/jobs/JobFunctionPicker";
import AllFiltersDrawer from "@/components/jobs/AllFiltersDrawer";
import type { JobFilterValues } from "@/components/jobs/JobFilterBar";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" } as JobFilterValues;

beforeEach(() => {
  vi.useFakeTimers();
  catalog.state = { options: [], loading: true, degraded: false };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a control whose read never answers", () => {
  it("keeps saying it is loading, then settles on the unavailable sentence", async () => {
    render(<JobFunctionPicker value="" onChange={() => {}} />);
    expect(screen.getByTestId("job-function-empty").textContent).toMatch(/Loading categories/);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });

    expect(screen.getByTestId("job-function-empty").textContent).toMatch(/Categories are unavailable right now/);
    expect(screen.getByTestId("job-function-empty").textContent).not.toMatch(/Loading categories/);
  });

  it("settles the required-years control the same way", async () => {
    render(
      <AllFiltersDrawer
        isOpen
        onClose={() => {}}
        filters={base}
        onApply={() => {}}
        onResetAll={() => {}}
        activeCount={0}
        yearsControl={{ ready: false, tabSupported: true, checking: true, saved: null }}
      />
    );
    expect(screen.getByText(/Checking whether required years can be used/)).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });

    expect(screen.getByText(/Required years of experience is not available right now/)).toBeTruthy();
    expect(screen.queryByText(/Checking whether required years can be used/)).toBeNull();
  });
});
