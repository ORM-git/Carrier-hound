// @vitest-environment jsdom
// 27 Dec 2026: the pill picker had no limit and the parser does. `parseJobFunctionNames` keeps twelve names and drops
// the rest without a word (src/lib/jobs/jobFunctionFilterV3.ts MAX_VALUES), so a reader who selected thirteen watched
// the thirteenth chip sit in the field while the request carried twelve - silent truncation, one surface later. The
// cap now lives in the control too, from the same number, and the field says so when it is reached.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return { ...real, phCapture: ph.phCapture };
});
const catalog = vi.hoisted(() => ({ state: { categories: [] as unknown[], loading: false, enabled: false } }));
vi.mock("../useJobFunctionCatalog", () => ({ useJobFunctionCatalog: () => catalog.state }));
const categoryCatalog = vi.hoisted(() => ({ state: { options: [] as unknown[], loading: false, degraded: false, approximate: false } }));
vi.mock("../useCategoryCatalog", () => ({ useCategoryCatalog: () => categoryCatalog.state }));

import JobFunctionPicker from "../JobFunctionPicker";
import { MAX_JOB_FUNCTION_VALUES, parseJobFunctionNames } from "@/lib/jobs/jobFunctionFilterV3";

const PILLS = Array.from({ length: 14 }, (_, i) => ({ pill: `Pill ${String(i + 1).padStart(2, "0")}`, jobs: 100 - i }));
const tree = [
  { category: "Healthcare", jobs: 1400, sections: [{ section: "Clinical", jobs: 1400, pills: PILLS }] },
];

const openFlyout = async () => {
  render(<JobFunctionPicker value="" onChange={() => {}} surface="sheet" onSelect={vi.fn()} />);
  fireEvent.click(await screen.findByTestId("job-function-field-trigger"));
  await screen.findByTestId("job-function-flyout");
};

const chipCount = () => screen.queryAllByTestId("job-function-chip").length;

beforeEach(() => {
  catalog.state = { categories: tree, loading: false, enabled: true };
  categoryCatalog.state = { options: [{ id: "engineering", label: "Engineering", count: 10 }], loading: false, degraded: false, approximate: false };
  ph.phCapture.mockReset();
});
afterEach(cleanup);

describe("the pill picker and the parser keep the same twelve", () => {
  it("refuses the thirteenth pill and says why, instead of showing a chip the request cannot carry", async () => {
    await openFlyout();
    for (const pill of PILLS) fireEvent.click(screen.getByRole("button", { name: pill.pill }));

    // The control stops at the parser's number, and the parser keeps every one of them.
    expect(chipCount()).toBe(MAX_JOB_FUNCTION_VALUES);
    expect(screen.getByTestId("job-function-cap-note")).toBeTruthy();
    const carried = parseJobFunctionNames(PILLS.slice(0, MAX_JOB_FUNCTION_VALUES).map((p) => p.pill).join("|"));
    expect(carried).toHaveLength(MAX_JOB_FUNCTION_VALUES);
  });

  it("lets a pill go again once the field is full, so the cap is a limit and not a dead end", async () => {
    await openFlyout();
    for (const pill of PILLS.slice(0, MAX_JOB_FUNCTION_VALUES)) fireEvent.click(screen.getByRole("button", { name: pill.pill }));
    expect(chipCount()).toBe(MAX_JOB_FUNCTION_VALUES);

    fireEvent.click(screen.getAllByTestId("job-function-chip-remove")[0]);
    expect(chipCount()).toBe(MAX_JOB_FUNCTION_VALUES - 1);
    fireEvent.click(screen.getByRole("button", { name: PILLS[MAX_JOB_FUNCTION_VALUES].pill }));
    expect(chipCount()).toBe(MAX_JOB_FUNCTION_VALUES);
  });
});
