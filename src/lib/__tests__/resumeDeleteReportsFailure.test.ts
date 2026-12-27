/**
 * The reader's "Delete resume" must never end in a success message for a delete that did not happen. These pin each
 * way the client delete can fail, and pin that the two-store delete is actually issued.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "user-1" } as any,
  userError: null as any,
  session: { access_token: "tok" } as any,
  deleteError: null as any,
  deleted: [] as string[],
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: state.userError }),
      getSession: async () => ({ data: { session: state.session } }),
    },
    from: (table: string) => ({
      delete: () => ({
        eq: async (_c: string, id: string) => {
          if (state.deleteError) return { error: state.deleteError };
          state.deleted.push(`${table}:${id}`);
          return { error: null };
        },
      }),
    }),
  }),
}));

import { deleteCandidateProfile } from "@/lib/resume/storage";

const realFetch = global.fetch;
let fetchCalls: { url: string; method?: string; auth?: string }[] = [];
let fetchStatus = 200;

beforeEach(() => {
  state.user = { id: "user-1" };
  state.userError = null;
  state.session = { access_token: "tok" };
  state.deleteError = null;
  state.deleted = [];
  fetchCalls = [];
  fetchStatus = 200;
  global.fetch = vi.fn(async (url: any, init: any) => {
    fetchCalls.push({ url: String(url), method: init?.method, auth: init?.headers?.Authorization });
    return new Response(JSON.stringify(fetchStatus === 200 ? { deleted: true } : { code: "RESUME_PARSE_DELETE_FAILED" }), {
      status: fetchStatus,
    });
  }) as any;
});

afterEach(() => {
  global.fetch = realFetch;
});

describe("deleteCandidateProfile", () => {
  it("deletes the facts and then the stored resume through the route", async () => {
    await expect(deleteCandidateProfile()).resolves.toBeUndefined();
    expect(state.deleted).toEqual(["candidate_profiles:user-1"]);
    expect(fetchCalls).toEqual([{ url: "/api/onboarding/resume", method: "DELETE", auth: "Bearer tok" }]);
  });

  it("throws instead of reporting success when there is no session user", async () => {
    state.user = null;
    state.userError = { message: "no session" };
    await expect(deleteCandidateProfile()).rejects.toThrow(/session expired/i);
    expect(state.deleted).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });

  it("throws when the facts delete fails", async () => {
    state.deleteError = { message: "permission denied" };
    await expect(deleteCandidateProfile()).rejects.toThrow(/permission denied/);
    expect(fetchCalls).toEqual([]);
  });

  it("throws when the stored resume cannot be removed, and names the code", async () => {
    fetchStatus = 500;
    await expect(deleteCandidateProfile()).rejects.toThrow(/RESUME_PARSE_DELETE_FAILED/);
  });
});
