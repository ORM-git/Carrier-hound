import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchJsonShared,
  resetSharedJsonFetch,
  SHARED_FETCH_DEADLINE_MS,
  SHARED_FETCH_MAX_AGE_MS,
} from "../sharedJsonFetch";

describe("fetchJsonShared", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => resetSharedJsonFetch());
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
    resetSharedJsonFetch();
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

  describe("a request that never settles", () => {
    it("fails only its own caller at the deadline, and the next reader gets a fresh request", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const fetchMock = vi
          .fn()
          .mockImplementationOnce(() => new Promise<Response>(() => {})) // never settles
          .mockImplementationOnce(async () => ({ ok: true, json: async () => ({ ok: true }) }) as unknown as Response);
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const first = fetchJsonShared("/api/jobs/capabilities", { deadlineMs: 1000 });
        const firstOutcome = first.then(
          () => "resolved",
          (error: Error) => error.message,
        );

        await vi.advanceTimersByTimeAsync(1000);
        expect(await firstOutcome).toContain("deadline");

        // Started after the first caller gave up: the entry had no waiters left, so this is a new request.
        const second = fetchJsonShared("/api/jobs/capabilities", { deadlineMs: 1000 });
        await expect(second).resolves.toEqual({ ok: true });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("never lets a later reader join an entry older than the maximum age", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const fetchMock = vi
          .fn()
          .mockImplementationOnce(() => new Promise<Response>(() => {}))
          .mockImplementationOnce(async () => ({ ok: true, json: async () => ({ fresh: true }) }) as unknown as Response);
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        // A caller still waiting on the stuck request, with a deadline long enough to outlive the maximum age.
        const stuck = fetchJsonShared("/api/jobs/capabilities", { deadlineMs: SHARED_FETCH_MAX_AGE_MS * 10 });
        stuck.catch(() => {});

        // Move the clock past the maximum age WITHOUT running the max-age timer. That is what a throttled background
        // tab does, and it leaves the age check at join time as the only thing stopping a later reader from joining
        // a request that is never going to answer.
        vi.setSystemTime(Date.now() + SHARED_FETCH_MAX_AGE_MS + 1);

        const later = fetchJsonShared("/api/jobs/capabilities", { deadlineMs: 1000 });
        await expect(later).resolves.toEqual({ fresh: true });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("still shares while the entry is young, so the fix does not undo the coalescing", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let release!: (value: Response) => void;
        const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        // Long deadline on the first caller so the half-age advance below is inside both its wait and the entry's life.
        const a = fetchJsonShared("/api/jobs/capabilities", { deadlineMs: SHARED_FETCH_MAX_AGE_MS * 2 });
        await vi.advanceTimersByTimeAsync(SHARED_FETCH_MAX_AGE_MS / 2);
        const b = fetchJsonShared("/api/jobs/capabilities", { deadlineMs: SHARED_FETCH_MAX_AGE_MS * 2 });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        release({ ok: true, json: async () => ({ shared: true }) } as unknown as Response);
        await expect(Promise.all([a, b])).resolves.toEqual([{ shared: true }, { shared: true }]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("uses a default deadline when the caller does not pass one", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const call = fetchJsonShared("/api/jobs/categories");
        const outcome = call.then(
          () => "resolved",
          (error: Error) => error.message,
        );
        await vi.advanceTimersByTimeAsync(SHARED_FETCH_DEADLINE_MS - 1);
        await Promise.resolve();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(await outcome).toContain("deadline");
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
