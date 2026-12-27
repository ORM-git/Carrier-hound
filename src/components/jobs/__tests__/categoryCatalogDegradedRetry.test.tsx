// @vitest-environment jsdom
// Owner, 23:19 tonight: a cold first /demo load showed "Categories are unavailable right now." while
// /api/jobs/categories answered in 1ms, and a reload a minute later listed all nineteen categories. The 1ms is the
// tell - the route answers a failed COUNT read immediately and stores nothing, so the next read is a fresh one.
//
// The chooser is the funnel's first interactive step now, so a blip there is a dead screen at the worst moment. The
// hook retries that answer once and keeps saying it is loading while it does; only two degraded answers in a row are
// taken as "nothing to show". Delete the retry and the first case below fails on the unavailable sentence.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const reads = vi.hoisted(() => ({ calls: 0, bodies: [] as any[] }));
vi.mock("@/lib/jobs/sharedJsonFetch", () => ({
  fetchJsonShared: async () => {
    const body = reads.bodies[Math.min(reads.calls, reads.bodies.length - 1)];
    reads.calls += 1;
    return body;
  },
}));

import JobFunctionPicker from "@/components/jobs/JobFunctionPicker";

const NINETEEN = Array.from({ length: 19 }, (_, i) => ({ id: `c${i}`, label: `Category ${i}`, count: 100 + i }));
const DEGRADED = { categories: [], degraded: true, approximate: false };

beforeEach(() => {
  vi.useFakeTimers();
  reads.calls = 0;
  reads.bodies = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a cold first load whose count read failed", () => {
  it("retries the degraded answer and lists the categories instead of a dead screen", async () => {
    reads.bodies = [DEGRADED, { categories: NINETEEN, degraded: false, approximate: false }];
    render(<JobFunctionPicker value="" onChange={() => {}} />);

    // The first answer is degraded; the list must still be saying it is loading, not that nothing exists.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("job-function-empty").textContent).toMatch(/Loading categories/);
    expect(screen.getByTestId("job-function-empty").textContent).not.toMatch(/unavailable/);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(reads.calls).toBe(2);
    expect(screen.getByRole("option", { name: /Category 0/ })).toBeTruthy();
    expect(screen.queryByTestId("job-function-empty")).toBeNull();
  });

  it("still says it is unavailable when two answers in a row carry no list", async () => {
    reads.bodies = [DEGRADED, DEGRADED];
    render(<JobFunctionPicker value="" onChange={() => {}} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(reads.calls).toBe(2);
    expect(screen.getByTestId("job-function-empty").textContent).toMatch(/Categories are unavailable right now/);
  });

  it("gives the reader a way out of the unavailable state, and it lists the categories", async () => {
    // Owner's screenshot, 20 Dec: "Categories are unavailable right now." on the funnel's first step, with nothing to
    // press. Two degraded answers are a moment, not a fact, so the surface offers the one action that costs nothing.
    reads.bodies = [DEGRADED, DEGRADED, { categories: NINETEEN, degraded: false, approximate: false }];
    render(<JobFunctionPicker value="" onChange={() => {}} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId("job-function-empty").textContent).toMatch(/unavailable/);

    const retry = screen.getByTestId("job-function-categories-retry");
    await act(async () => {
      retry.click();
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(reads.calls).toBe(3);
    expect(screen.getByRole("option", { name: /Category 0/ })).toBeTruthy();
    expect(screen.queryByTestId("job-function-empty")).toBeNull();
  });
});
