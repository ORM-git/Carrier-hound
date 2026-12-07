import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

const run = async (body: unknown) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  return getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
};

describe("recommended path: degraded 200", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("degraded + empty list is the retry state (isDegraded true, error degraded)", async () => {
    const r = await run({ jobs: [], totalCount: 0, degraded: "pool-timeout" });
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBe("degraded");
  });
  it("degraded + a real list still renders (isDegraded false, list kept)", async () => {
    const r = await run({ jobs: [{ id: "j1", title: "Marketing Manager", company: "Acme" }], totalCount: 1, degraded: "pool-timeout" });
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(1);
  });
  it("healthy response is unchanged", async () => {
    const r = await run({ jobs: [{ id: "j1", title: "Marketing Manager", company: "Acme" }], totalCount: 1 });
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(1);
  });
});
