// A reader who deletes their resume must not keep a feed built from it (30 Dec 2026).
//
// The pool is keyed by user and holds for five minutes, so the delete has to clear it. This cell drives the real DELETE
// handler and reads the cache back through the same module the route uses, so it fails if the invalidation is removed -
// the mutation that reds it is deleting the `invalidateFeedPrepool` call from the route.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  // The cache, as the module would hold it: one entry per user, cleared by invalidateFeedPrepool.
  cache: new Map<string, unknown>(),
  invalidated: [] as string[],
  deletes: [] as string[],
}));

vi.mock("@/lib/jobs/feedPrepoolCache", () => ({
  invalidateFeedPrepool: async (userId: string) => {
    state.invalidated.push(userId);
    return state.cache.delete(`profile:${userId}`);
  },
  readFeedPrepool: async (kind: string, userId: string) => state.cache.get(`${kind}:${userId}`) ?? null,
  writeFeedPrepool: async (kind: string, userId: string, value: unknown) => {
    state.cache.set(`${kind}:${userId}`, value);
    return true;
  },
}));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u_1" } }, error: null }) },
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        delete: () => {
          state.deletes.push(table);
          return chain;
        },
        eq: () => chain,
        maybeSingle: async () => ({ data: { storage_path: null }, error: null }),
        then: (resolve: any) => resolve({ error: null }),
      };
      return chain;
    },
    storage: { from: () => ({ remove: async () => ({ error: null }) }) },
  }),
  getClientIpFromRequest: () => "127.0.0.1",
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => undefined }));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimitStrict: async () => ({ allowed: true }) }));
vi.mock("@/lib/auth/onboarding", () => ({ hasNoCuratedFacts: () => true, syncParsedResumeFactsAtCommit: async () => true }));

import { readFeedPrepool, writeFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { DELETE } from "../resume/route";

describe("deleting a resume clears the feed pool built from it", () => {
  beforeEach(() => {
    state.cache.clear();
    state.invalidated = [];
    state.deletes = [];
  });

  it("a read after the delete does not serve the deleted profile", async () => {
    await writeFeedPrepool("profile", "u_1", { resumeId: "gone" });
    expect(await readFeedPrepool("profile", "u_1")).toEqual({ resumeId: "gone" });

    const res = await DELETE(new Request("http://localhost/api/onboarding/resume", {
      method: "DELETE",
      headers: { authorization: "Bearer tok" },
    }));
    expect(res.status).toBe(200);
    // The row is gone from the database and the pool that was built from it is gone with it.
    expect(state.deletes).toContain("onboarding_resume_profiles");
    expect(await readFeedPrepool("profile", "u_1")).toBeNull();
    expect(state.invalidated).toContain("u_1");
  });
});
