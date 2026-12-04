// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOwnedPlan } from "@/lib/billing/ownedPlan";

// Plan-lock source of truth: GET /api/billing/plan-eligibility (Bearer, no-store).
describe("getOwnedPlan (plan-eligibility wiring)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the current plan code from the eligibility endpoint", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          currentPlan: { code: "monthly", expiresAt: "2027-01-01T00:00:00Z" },
          plans: {
            weekly: { purchasable: false, reason: "PLAN_DOWNGRADE", upgrade: false },
            monthly: { purchasable: false, reason: "PLAN_ALREADY_OWNED", upgrade: false },
            quarterly: { purchasable: true, reason: null, upgrade: true },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", mockFetch);
    await expect(getOwnedPlan("tok-1")).resolves.toBe("monthly");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/billing/plan-eligibility",
      expect.objectContaining({ headers: { Authorization: "Bearer tok-1" }, cache: "no-store" })
    );
  });

  it("returns null when no plan is owned", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ currentPlan: null, plans: {} }), { status: 200 })
    ));
    await expect(getOwnedPlan("tok-1")).resolves.toBeNull();
  });

  it("degrades to null on 503 PLAN_CHECK_UNAVAILABLE and on network failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "x", code: "PLAN_CHECK_UNAVAILABLE" }), { status: 503 })
    ));
    await expect(getOwnedPlan("tok-1")).resolves.toBeNull();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    await expect(getOwnedPlan("tok-1")).resolves.toBeNull();
  });

  it("never calls the endpoint without a token", async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    await expect(getOwnedPlan(null)).resolves.toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
