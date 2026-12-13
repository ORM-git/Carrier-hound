// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCategoryCatalog } from "../useCategoryCatalog";

/**
 * The catalog is fetched for a list the reader may never open a panel for, so the fetch waits for idle and never
 * competes with the feed's own first paint (owner, 12 Dec). It also must never make noise: a failed prefetch is
 * invisible, and opening the panel on a cold cache still works, just slower.
 */

const Probe = ({ countryCode }: { countryCode?: string }) => {
  const { options, loading, degraded } = useCategoryCatalog({ countryCode });
  return (
    <div>
      <span data-testid="state">{loading ? "loading" : degraded ? "degraded" : "ready"}</span>
      <span data-testid="ids">{options.map((o) => o.id).join(",")}</span>
    </div>
  );
};

const body = (ids: string[]) => ({
  degraded: false,
  approximate: false,
  categories: ids.map((id) => ({ id, label: id, count: 1 })),
});

const okFetch = (ids: string[]) => vi.fn(async (_input: string) => new Response(JSON.stringify(body(ids)), { status: 200 }));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("category catalog prefetch", () => {
  it("does not fetch during the first paint, and fetches once the browser is idle", async () => {
    const fetchMock = okFetch(["data", "ai"]);
    vi.stubGlobal("fetch", fetchMock);
    render(<Probe countryCode="IDLE1" />);
    // Nothing has been asked for yet: the feed's own first paint owns this moment.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("state").textContent).toBe("loading");

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/jobs/categories?countryCode=IDLE1");
    expect(screen.getByTestId("state").textContent).toBe("ready");
    expect(screen.getByTestId("ids").textContent).toBe("data,ai");
  });

  it("hands a loaded list to the next surface instead of fetching it again", async () => {
    const fetchMock = okFetch(["data"]);
    vi.stubGlobal("fetch", fetchMock);
    const first = render(<Probe countryCode="SHARED1" />);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId("ids").textContent).toBe("data");
    first.unmount();

    // The drawer opening later reads the same answer with no request and no loading state.
    render(<Probe countryCode="SHARED1" />);
    expect(screen.getByTestId("state").textContent).toBe("ready");
    expect(screen.getByTestId("ids").textContent).toBe("data");
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed prefetch invisible, and a later mount tries again rather than inheriting the failure", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_input: string) => { throw new Error("network down"); });
    vi.stubGlobal("fetch", fetchMock);
    const first = render(<Probe countryCode="FAIL1" />);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    // Degraded, quiet: no option list invented, no toast, nothing in the console.
    expect(screen.getByTestId("state").textContent).toBe("degraded");
    expect(errors).not.toHaveBeenCalled();
    expect(warns).not.toHaveBeenCalled();
    first.unmount();

    vi.stubGlobal("fetch", okFetch(["data"]));
    render(<Probe countryCode="FAIL1" />);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId("state").textContent).toBe("ready");
    expect(screen.getByTestId("ids").textContent).toBe("data");
  });
});
