import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

afterEach(() => { vi.unstubAllGlobals(); });

describe("getLiveJobs passes the server's isPro through", () => {
  const run = async (body: any) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
    return getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
  };
  it("isPro true from the body reaches the caller", async () => {
    const r = await run({ jobs: [], totalCount: 0, isPro: true });
    expect(r.isPro).toBe(true);
  });
  it("isPro false reaches the caller", async () => {
    const r = await run({ jobs: [], totalCount: 0, isPro: false });
    expect(r.isPro).toBe(false);
  });
  it("absent isPro stays absent, never invented", async () => {
    const r = await run({ jobs: [], totalCount: 0 });
    expect(r.isPro).toBeUndefined();
  });
});
