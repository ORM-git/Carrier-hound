// A reader who deletes their resume must not keep a feed built from it (30 Dec 2026).
//
// The pool is keyed by user and holds for five minutes, so the delete has to clear it. This cell drives the real DELETE
// handler and reads the cache back through the same module the route uses, so it fails if the invalidation is removed -
// the mutation that reds it is deleting the `invalidateFeedPrepool` call from the route.
//
// The database is the shared in-memory stub (`src/lib/auth/__tests__/fakeSupabase.ts`), not a chain rolled here. The
// route performs three deletes, one update and a storage removal, and a hand-rolled chain that models only the deletes
// it was written against answers `update is not a function` the moment the route learns a fourth call - which is what
// happened to this file on 30 Dec 2026.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  // The cache, as the module would hold it: one entry per user, cleared by invalidateFeedPrepool.
  cache: new Map<string, unknown>(),
  invalidated: [] as string[],
  db: null as any,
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
  getSupabaseAdminClient: () => state.db.client,
  getClientIpFromRequest: () => "127.0.0.1",
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => undefined }));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimitStrict: async () => ({ allowed: true }) }));
vi.mock("@/lib/auth/onboarding", () => ({ hasNoCuratedFacts: () => true, syncParsedResumeFactsAtCommit: async () => true }));

import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";
import { readFeedPrepool, writeFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { DELETE } from "../resume/route";

describe("deleting a resume clears the feed pool built from it", () => {
  beforeEach(() => {
    state.cache.clear();
    state.invalidated = [];
    state.db = createFakeSupabase();
  });

  it("a read after the delete does not serve the deleted profile", async () => {
    // The session is the stub's own: `auth.getUser(token)` answers for a user it signed up, so the token here is that
    // user's id. Nothing is stubbed per-call, which is the point of using the shared stub.
    const reader = state.db.signUp("reader@example.com");
    await writeFeedPrepool("profile", reader.id, { resumeId: "gone" });
    expect(await readFeedPrepool("profile", reader.id)).toEqual({ resumeId: "gone" });

    const res = await DELETE(new Request("http://localhost/api/onboarding/resume", {
      method: "DELETE",
      headers: { authorization: `Bearer ${reader.id}` },
    }));
    expect(res.status).toBe(200);
    // The row is gone from the database and the pool that was built from it is gone with it.
    expect(state.db.calls).toContain("delete:onboarding_resume_profiles");
    expect(await readFeedPrepool("profile", reader.id)).toBeNull();
    expect(state.invalidated).toContain(reader.id);
  });
});
