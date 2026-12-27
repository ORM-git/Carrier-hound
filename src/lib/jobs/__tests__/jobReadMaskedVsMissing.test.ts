// @vitest-environment jsdom
// A single-job read used to answer a bare null for two different things: the server refused this row (403 gate)
// and the row does not exist. The detail view treated null as "no such job", so a withheld job rendered as a
// 404-shaped state and its id was cleared from the URL. readLiveJobById now says which it was; getLiveJobById
// keeps returning the job or null so the six other call sites do not change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const counters = vi.hoisted(() => ({ from: 0 }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: () => {
      counters.from += 1;
      const b: any = new Proxy({}, { get: (_t, prop) => (prop === "then" ? (res: any) => Promise.resolve({ data: null, error: null }).then(res) : () => b) });
      return b;
    },
  }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { getLiveJobById, readLiveJobById } from "@/lib/jobs/service";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
beforeEach(() => { counters.from = 0; });

const stub = (body: unknown, status = 200) => {
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(body), { status })) as any;
};

const ROW = {
  id: "found-1", title: "Data Analyst", company: "Acme", location: "Remote", category: "data",
  remote: true, country: "IN", type: "full-time", directSource: true, applyUrl: "https://x.invalid/a",
  description: "x", skills: [], status: "active", is_active: true, posted_at: new Date().toISOString(),
};

describe("a single-job read says whether the job is withheld or absent", () => {
  it("a 403 gate is masked, not missing", async () => {
    stub({ error: "forbidden" }, 403);
    await expect(readLiveJobById("gated-1", false)).resolves.toEqual({ status: "masked" });
    await expect(getLiveJobById("gated-1", false)).resolves.toBeNull();
  });

  it("a definitive not-found marker is missing", async () => {
    stub({ jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null, jobLookup: "not-found" });
    await expect(readLiveJobById("absent-1", false)).resolves.toEqual({ status: "missing" });
  });

  it("an ambiguous empty answer whose fallback finds nothing is masked, not missing", async () => {
    stub({ jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null });
    const result = await readLiveJobById("ambiguous-1", false);
    expect(result).toEqual({ status: "masked" });
    expect(counters.from).toBeGreaterThan(0);
  });

  it("a returned row is found, and a caller's edit cannot reach the shared copy", async () => {
    stub({ jobs: [ROW], totalCount: 1, hasNextPage: false, hasMore: false, nextCursor: null, jobLookup: null });
    const first = await readLiveJobById("found-1", false);
    expect(first.status).toBe("found");
    if (first.status === "found") {
      expect(first.job.id).toBe("found-1");
      first.job.matchScore = 99;
    }
    const second = await readLiveJobById("found-1", false);
    expect(second.status === "found" ? second.job.matchScore : undefined).not.toBe(99);
  });

  it("an empty id is missing, never a masked job", async () => {
    await expect(readLiveJobById("   ", false)).resolves.toEqual({ status: "missing" });
  });
});
