import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { FEED_STALL_TIMEOUT_MS } from "@/lib/jobs/stallGuard";

// The search route can be slow enough that the response never arrives. Before this guard the browser waited
// with no bound at all, which the user sees as a dead page with no status code. It now has to resolve to a
// renderable degraded answer.

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the server search path always resolves", () => {
  it("a request that never answers becomes a degraded answer, not an endless wait", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => reject(new Error("aborted by stall guard")));
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = getLiveJobs({ baseUrl: "http://fixture.invalid", search: "engineer", page: 1, pageSize: 25 });
    await vi.advanceTimersByTimeAsync(FEED_STALL_TIMEOUT_MS + 1000);
    const result = await pending;

    expect(fetchMock).toHaveBeenCalled();
    expect(result.jobs).toEqual([]);
    expect(result.isDegraded).toBe(true);
    expect(result.error).toBe("degraded");
  });
});
