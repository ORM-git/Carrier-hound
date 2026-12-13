import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJsonShared, resetSharedJsonFetch } from "../sharedJsonFetch";

describe("fetchJsonShared", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => resetSharedJsonFetch());
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it("issues one request for two callers that overlap in time", async () => {
    let resolve!: (value: unknown) => void;
    const gate = new Promise((r) => { resolve = r; });
    const fetchMock = vi.fn(() => gate as Promise<Response>);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const a = fetchJsonShared("/api/jobs/capabilities", { cache: "no-store" });
    const b = fetchJsonShared("/api/jobs/capabilities", { cache: "no-store" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolve({ ok: true, json: async () => ({ requiredYearsFilter: true }) } as unknown as Response);
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual({ requiredYearsFilter: true });
    expect(rb).toEqual(ra);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not coalesce calls that do not overlap", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ n: 1 }) }) as unknown as Response);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await fetchJsonShared("/api/jobs/categories");
    await fetchJsonShared("/api/jobs/categories");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drops the in-flight entry on failure, so a caller's retry issues a new request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) } as unknown as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) } as unknown as Response);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(fetchJsonShared("/api/jobs/categories")).rejects.toThrow("503");
    await expect(fetchJsonShared("/api/jobs/categories")).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps different URLs separate", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }) as unknown as Response);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await Promise.all([fetchJsonShared("/api/jobs/categories"), fetchJsonShared("/api/jobs/capabilities")]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
