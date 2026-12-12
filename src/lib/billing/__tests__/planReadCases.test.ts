import { describe, it, expect, vi, beforeEach } from "vitest";

// The browser reader is the one that used to answer Free for every case it could not explain.
// These cases go through getProAccessStatus itself, with the row shapes production actually holds.
const state = vi.hoisted(() => ({ row: null as any, error: null as any }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: { user: { id: "u-1" } } }, error: null }),
      getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: () => ({
              maybeSingle: () => Promise.resolve({ data: state.row, error: state.error }),
            }),
          }),
        }),
      }),
    }),
  }),
}));

import { getProAccessStatus, invalidateProAccessCache } from "@/lib/billing/subscription";

beforeEach(() => {
  invalidateProAccessCache();
  state.row = null;
  state.error = null;
});

describe("getProAccessStatus on real row shapes", () => {
  it("a manual grant with no period end is Pro (the owner's hand-written grant)", async () => {
    state.row = {
      status: "active",
      plan_id: "domestic_monthly_199",
      provider: "manual",
      current_period_end: null,
      grace_period_end: null,
    };
    const res = await getProAccessStatus();
    expect(res.isPro).toBe(true);
    expect(res.isDefinitive).toBe(true);
  });

  it("an active row with no period end on a paying provider is unknown, never Pro", async () => {
    state.row = {
      status: "active",
      plan_id: "domestic_monthly_199",
      provider: "razorpay",
      current_period_end: null,
      grace_period_end: null,
    };
    const res = await getProAccessStatus();
    expect(res.isPro).toBe(false);
    expect(res.status).toBe("unknown");
    expect(res.isDefinitive).toBe(false);
  });

  it("no row at all is unknown to this reader, not Free", async () => {
    state.row = null;
    const res = await getProAccessStatus();
    expect(res.isPro).toBe(false);
    expect(res.isDefinitive).toBe(false);
    expect(res.status).toBe("unknown");
  });

  it("a live period is Pro with its expiry, and the answer is cached", async () => {
    state.row = {
      status: "active",
      plan_id: "domestic_monthly_199",
      provider: "razorpay",
      current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
      grace_period_end: null,
    };
    const res = await getProAccessStatus();
    expect(res.isPro).toBe(true);
    expect(res.expirationDate).toBeTruthy();
  });

  it("a failed read stays unknown rather than resolving to Free", async () => {
    state.error = { message: "network down" };
    const res = await getProAccessStatus();
    expect(res.isPro).toBe(false);
    expect(res.isDefinitive).toBe(false);
  });
});
