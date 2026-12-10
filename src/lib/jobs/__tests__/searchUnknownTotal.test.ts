// Owner 10 Dec: a failed search may not answer "0 jobs". Zero is a claim, unknown is the truth, and the rows we
// happen to hold are not a total either. The other direction matters just as much: a genuine empty result keeps
// claiming its zero honestly, so the fix cannot turn a real zero into a failure.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));
afterEach(() => { vi.unstubAllGlobals(); });

const stub = (status: number, body: unknown) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
  return getLiveJobs({ baseUrl: "http://t" });
};

describe("the search path never renders a failed answer as a confirmed zero", () => {
  it("503 from the search route: total stays unknown", async () => {
    const r = await stub(503, { degraded: true, jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null });
    expect(r.isDegraded).toBe(true);
    expect(r.totalCount).toBeNull();
  });

  it("403 from the search route: total stays unknown", async () => {
    const r = await stub(403, { jobs: [], totalCount: 0 });
    expect(r.error).toBe("forbidden");
    expect(r.totalCount).toBeNull();
  });

  it("a 200 body that says degraded with zero rows: total stays unknown", async () => {
    const r = await stub(200, { degraded: true, jobs: [], totalCount: 0, totalCountScope: "matched", hasNextPage: false, nextCursor: null });
    expect(r.isDegraded).toBe(true);
    expect(r.totalCount).toBeNull();
  });

  it("a healthy empty answer keeps its zero", async () => {
    const r = await stub(200, { jobs: [], totalCount: 0, totalCountScope: "matched", hasNextPage: false, nextCursor: null });
    expect(r.isDegraded).toBe(false);
    expect(r.totalCount).toBe(0);
    expect(r.totalCountScope).toBe("matched");
  });
});
