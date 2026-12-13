// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useCategoryCatalog } from "@/components/jobs/useCategoryCatalog";

/**
 * Owner, 13 Dec: no error state on the signed-in path, and a role picker the reader is already using must not be
 * emptied by a failed read of its list.
 *
 * The categories call is one of several on the feed, and a single failure used to leave `options: []` in place for
 * the rest of the session: the drawer and the phone sheet both read this hook, so the reader's role filter simply
 * vanished until they changed a country or job-type filter. It is now retried once, and a read that still fails
 * keeps the list already on screen.
 */

const OK = (categories: Array<{ id: string; label: string; count: number }>, extra: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ categories, ...extra }),
});

const FAIL = { ok: false, status: 503, json: async () => ({}) };

const twoCategories = [
  { id: "engineering", label: "Engineering & Software", count: 1200 },
  { id: "data", label: "Data & Analytics", count: 340 },
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useCategoryCatalog keeps the list it already showed", () => {
  it("keeps the categories on screen when a later read fails twice, and retries that read once", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(OK(twoCategories))
      .mockResolvedValue(FAIL);
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(
      (props: { countryCode?: string | null }) => useCategoryCatalog(props),
      { initialProps: { countryCode: "" } }
    );

    await waitFor(() => expect(result.current.options).toHaveLength(2));
    expect(result.current.degraded).toBe(false);

    // A new filter key re-reads the list. Both attempts fail.
    rerender({ countryCode: "IN" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.options.map((o) => o.id)).toEqual(["engineering", "data"]);
    // Nothing to recover: the picker stays usable and does not claim to be unavailable.
    expect(result.current.degraded).toBe(false);
  });

  it("says the list is unavailable when nothing was ever loaded, after one retry", async () => {
    const fetchMock = vi.fn().mockResolvedValue(FAIL);
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useCategoryCatalog());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.options).toEqual([]);
    expect(result.current.degraded).toBe(true);
  });

  it("keeps the list when the route answers 200 with degraded:true and no counts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(OK(twoCategories))
      .mockResolvedValue(OK([], { degraded: true, source: "function" }));
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(
      (props: { jobType?: string | null }) => useCategoryCatalog(props),
      { initialProps: { jobType: "" } }
    );

    await waitFor(() => expect(result.current.options).toHaveLength(2));
    rerender({ jobType: "full-time" });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.options).toHaveLength(2);
    expect(result.current.degraded).toBe(false);
  });

  it("takes a healthy empty answer as empty, because a category with nothing behind it is a dead end", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(OK(twoCategories))
      .mockResolvedValue(OK([]));
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(
      (props: { countryCode?: string | null }) => useCategoryCatalog(props),
      { initialProps: { countryCode: "" } }
    );

    await waitFor(() => expect(result.current.options).toHaveLength(2));
    rerender({ countryCode: "AQ" });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.options).toEqual([]);
    expect(result.current.degraded).toBe(false);
  });
});
