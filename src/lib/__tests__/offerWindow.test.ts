import { describe, it, expect } from "vitest";
import {
  OFFER_WINDOW_MINUTES,
  offerStatus,
  toOfferView,
  validateOfferForOrder,
  checkOfferOrderStillPayable,
} from "@/lib/billing/offers";
import { safeInternalPath } from "@/lib/billing/returnTo";
import { PLAN_DEFINITIONS } from "@/lib/billing/quota";

/**
 * Owner, 14 Dec 2026: "24 hours nhi banana, 40 unlimited chalte rahe". The 40% offer had a 10-minute window
 * on 5 Dec, then 24 hours on 14 Dec; it now has no time limit at all and lasts until it is used. The percent,
 * the prices and the first-payment-only rule are untouched; only the clock went.
 */
const ID = "11111111-1111-4111-8111-111111111111";
const row = (o: Record<string, unknown> = {}) => ({
  id: ID,
  plan_code: "monthly",
  percent: 40,
  issued_at: "2026-12-04T00:00:00Z",
  expires_at: "2026-12-04T00:10:00Z", // long past
  server_now: "2026-12-14T00:00:00Z",
  expired: true, // the database still reports it; nothing here acts on it
  consumed: false,
  ...o,
});
const admin = (r: any, err: any = null) => ({ rpc: async () => ({ data: r ? [r] : [], error: err }) });
const monthly = { type: "plan", code: "monthly", amount_paise: PLAN_DEFINITIONS.monthly.price_paise };

describe("the 40% offer has no time limit", () => {
  it("a row whose window closed long ago is still an active offer", () => {
    expect(offerStatus({ consumed: false })).toBe("active");
    expect(offerStatus({ consumed: true })).toBe("used");
    const view = toOfferView(row() as any);
    expect(view.status).toBe("active");
    // Nothing to count down: the view carries no deadline at all.
    expect("expiresAt" in view).toBe(false);
    expect("serverNow" in view).toBe(false);
  });

  it("the order path prices a lapsed row at 40% off instead of refusing it", async () => {
    const r = await validateOfferForOrder(admin(row({ expired: true })), "u1", ID, monthly);
    expect(r).toMatchObject({ ok: true, percent: 40 });
  });

  it("a paid order still ends it (first payment only, owner 5 Dec)", async () => {
    expect(await validateOfferForOrder(admin(row({ consumed: true })), "u1", ID, monthly)).toMatchObject({
      ok: false,
      code: "OFFER_USED",
    });
  });

  it("the verify gate only proves the offer is the caller's, never that a clock still runs", async () => {
    expect(await checkOfferOrderStillPayable(admin(row({ expired: true })), "u1", ID)).toEqual({ ok: true });
    expect(
      await checkOfferOrderStillPayable(admin(row()), "u1", "22222222-2222-4222-8222-222222222222")
    ).toMatchObject({ ok: false, code: "OFFER_UNAVAILABLE" });
    expect(await checkOfferOrderStillPayable(admin(null), "u1", ID)).toMatchObject({ ok: false, code: "OFFER_UNAVAILABLE" });
  });

  it("the duration handed to the database stays inside what the function accepts", () => {
    // public.issue_pricing_offer raises 'invalid offer duration' above 1440 minutes. That argument is storage,
    // not a validity rule: nothing reads expires_at to decide whether an offer still works.
    expect(OFFER_WINDOW_MINUTES).toBe(24 * 60);
    expect(OFFER_WINDOW_MINUTES).toBeLessThanOrEqual(1440);
  });
});

describe("safeInternalPath", () => {
  it("accepts a path on this site", () => {
    expect(safeInternalPath("/jobs?id=abc-123")).toBe("/jobs?id=abc-123");
    expect(safeInternalPath("/jobs")).toBe("/jobs");
  });

  it("refuses anything that would leave this site", () => {
    expect(safeInternalPath("https://evil.example/pay")).toBeNull();
    expect(safeInternalPath("//evil.example/pay")).toBeNull();
    expect(safeInternalPath("/\\evil.example/pay")).toBeNull();
    expect(safeInternalPath("/jobs\\..\\admin")).toBeNull();
    expect(safeInternalPath("javascript:alert(1)")).toBeNull();
  });

  it("refuses junk, blanks and control characters", () => {
    expect(safeInternalPath(null)).toBeNull();
    expect(safeInternalPath(undefined)).toBeNull();
    expect(safeInternalPath(42)).toBeNull();
    expect(safeInternalPath("")).toBeNull();
    expect(safeInternalPath("   ")).toBeNull();
    expect(safeInternalPath("/jobs\nLocation: https://evil.example")).toBeNull();
    expect(safeInternalPath("/" + "a".repeat(600))).toBeNull();
  });
});
