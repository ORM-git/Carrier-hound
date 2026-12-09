import { afterEach, describe, expect, it, vi } from "vitest";

// A real client whose session read fails both times: the refresh raced or the auth service refused.
const failingGetSession = vi.fn(async () => { throw new Error("refresh raced"); });
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: failingGetSession } }),
}));

describe("the feed never fetches as a guest after a failed session read", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("returns the retryable state and sends no request at all", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r.error).toBe("session_unavailable");
    expect(r.jobs).toHaveLength(0);
    expect(failingGetSession).toHaveBeenCalledTimes(2);
  });
});
