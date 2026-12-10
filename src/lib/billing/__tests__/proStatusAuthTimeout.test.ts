import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Parent, 10 Dec (#1528): the /jobs bootstrap waits on this read before it fires the feed. A session restore that
// never settles used to leave the promise pending forever; both auth reads are now capped at 5s.
const state = vi.hoisted(() => ({ hangSession: false, hangUser: false, sessionCalls: 0, userCalls: 0 }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: () => {
        state.sessionCalls++;
        if (state.hangSession) return new Promise(() => {});
        return Promise.resolve({ data: { session: null }, error: null });
      },
      getUser: () => {
        state.userCalls++;
        if (state.hangUser) return new Promise(() => {});
        return Promise.resolve({ data: { user: null }, error: null });
      },
    },
    from: () => {
      throw new Error("FIXTURE: no database access in this test");
    },
  }),
}));

import { getProAccessStatus, AUTH_READ_TIMEOUT_MS } from "@/lib/billing/subscription";

beforeEach(() => {
  state.hangSession = false;
  state.hangUser = false;
  state.sessionCalls = 0;
  state.userCalls = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("getProAccessStatus auth reads are capped", () => {
  it("a session read that never settles resolves as no session instead of hanging", async () => {
    state.hangSession = true;
    const pending = getProAccessStatus();
    await vi.advanceTimersByTimeAsync(AUTH_READ_TIMEOUT_MS);
    const res = await pending;

    expect(res.isPro).toBe(false);
    // A timeout is not evidence of the tier: it must not come back as definitively Free.
    expect(res.isDefinitive).toBe(false);
    expect(state.sessionCalls).toBe(1);
  });

  it("a getUser read that never settles resolves as no user instead of hanging", async () => {
    state.hangUser = true;
    const pending = getProAccessStatus();
    await vi.advanceTimersByTimeAsync(AUTH_READ_TIMEOUT_MS * 2);
    const res = await pending;

    expect(res.isPro).toBe(false);
    expect(state.sessionCalls).toBe(1);
    expect(state.userCalls).toBe(1);
  });

  it("a session read that answers no session stays definitive, because that is a real answer", async () => {
    const res = await getProAccessStatus();

    expect(res.isPro).toBe(false);
    expect(res.isDefinitive).toBe(true);
  });

  it("the cap is the same 5s bound getAuthUser puts on its own auth read", () => {
    expect(AUTH_READ_TIMEOUT_MS).toBe(5000);
  });
});
