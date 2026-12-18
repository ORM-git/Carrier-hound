// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

/**
 * Owner, 18 Dec 2026: choosing a category produced no pageview and no event at all. The pageview effect keys on
 * pathname and ignores query-only churn by design, so the demo's chooser rewrote the URL and the funnel read the step
 * as zero. category_selected is captured where the selection commits - inside the picker - so every surface that
 * mounts it reports the step without each call site having to remember.
 */

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return { ...real, phCapture: ph.phCapture };
});

import AllFiltersDrawer from "../AllFiltersDrawer";
import JobFunctionPicker from "../JobFunctionPicker";
import type { JobFilterValues } from "../JobFilterBar";

const filters: JobFilterValues = {
  location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match",
};

const CATALOG = [
  { id: "engineering", label: "Engineering & Software", count: 84915 },
  { id: "devops", label: "DevOps & Cloud", count: 21472 },
];

const selected = () => ph.phCapture.mock.calls.filter((c) => c[0] === "category_selected");

beforeEach(() => {
  ph.phCapture.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ degraded: false, approximate: false, categories: CATALOG }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("category_selected", () => {
  it("carries the id, the surface and the tier when the reader picks in the feed's drawer", async () => {
    render(
      <AllFiltersDrawer
        isOpen onClose={vi.fn()} filters={filters} onApply={vi.fn()} onResetAll={vi.fn()} activeCount={0}
        categoryTier="free"
      />
    );
    const row = await screen.findByRole("option", { name: /DevOps & Cloud/ });
    fireEvent.click(row);
    expect(selected()).toHaveLength(1);
    expect(selected()[0][1]).toEqual({ category: "devops", surface: "feed", tier: "free" });
  });

  it("names the demo surface when the picker sits on the demo route", async () => {
    // The demo re-exports the feed's page, so nothing but the path says which surface this is.
    window.history.replaceState(null, "", "/demo?phase=category");
    render(<JobFunctionPicker value="" onChange={vi.fn()} idPrefix="demo-category" tier="guest" />);
    fireEvent.click(await screen.findByRole("option", { name: /DevOps & Cloud/ }));
    expect(selected()).toHaveLength(1);
    expect(selected()[0][1]).toEqual({ category: "devops", surface: "demo", tier: "guest" });
  });

  it("sends the tier the page resolved, and says unknown rather than guessing free", async () => {
    // A page that has not resolved the plan must not have its readers counted as Free.
    render(<JobFunctionPicker value="" onChange={vi.fn()} idPrefix="demo-category" />);
    fireEvent.click(await screen.findByRole("option", { name: /DevOps & Cloud/ }));
    expect(selected()[0][1].tier).toBe("unknown");
  });

  it("is silent when the reader clears the pick, because that is the absence of a choice", async () => {
    render(<JobFunctionPicker value="devops" onChange={vi.fn()} idPrefix="demo-category" tier="paid" />);
    const active = await screen.findByRole("option", { name: /DevOps & Cloud/ });
    await waitFor(() => expect(active.getAttribute("aria-selected")).toBe("true"));
    fireEvent.click(active);
    expect(selected()).toHaveLength(0);
  });

  it("still commits the selection it captures, so the event cannot take the filter with it", async () => {
    const onChange = vi.fn();
    render(<JobFunctionPicker value="" onChange={onChange} idPrefix="demo-category" tier="paid" />);
    fireEvent.click(await screen.findByRole("option", { name: /DevOps & Cloud/ }));
    expect(onChange).toHaveBeenCalledWith("devops");
  });
});
