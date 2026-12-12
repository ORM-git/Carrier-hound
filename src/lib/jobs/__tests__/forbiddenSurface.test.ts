import { afterEach, describe, expect, it, vi } from "vitest";
import { forbiddenSurfaceFromBody, readForbiddenSurface } from "@/lib/jobs/forbiddenSurface";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

afterEach(() => { vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

describe("a rejected request says which surface it belongs on", () => {
  it("reads a suspension as the blocked-account surface", () => {
    expect(forbiddenSurfaceFromBody({ error: "Account suspended. Access revoked by administrator." })).toBe("suspended");
  });

  it("reads the entitlement gate as the paywall", () => {
    expect(forbiddenSurfaceFromBody({ error: "Pro subscription required to access full job details." })).toBe("paywall");
  });

  it("takes the paywall, the recoverable one, when the body cannot be read", async () => {
    expect(await readForbiddenSurface({ json: async () => { throw new Error("damaged body"); } })).toBe("paywall");
  });
});

describe("the service carries the surface, and only for a rejection", () => {
  it("marks a suspended 403 as suspended", async () => {
    json({ error: "Account suspended. Access revoked by administrator." }, 403);
    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(res.error).toBe("forbidden");
    expect(res.forbiddenSurface).toBe("suspended");
  });

  it("marks a Pro 403 as the paywall", async () => {
    json({ error: "Pro subscription required to access full job details." }, 403);
    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(res.error).toBe("forbidden");
    expect(res.forbiddenSurface).toBe("paywall");
  });

  it("leaves an honest empty answer alone: no error, no surface", async () => {
    json({ jobs: [], totalCount: 0 });
    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(res.error).toBeUndefined();
    expect(res.forbiddenSurface).toBeUndefined();
    expect(res.jobs).toEqual([]);
  });
});
