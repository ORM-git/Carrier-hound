import { describe, it, expect } from "vitest";
import { decideEntitlement } from "../entitlementRules";

// One decision table, three outcomes. The cases below are the ones that were conflated:
// a manual grant with no end date (real row in production), a malformed active row with
// no end date (must never be perpetual), and a period that simply ran out.
const NOW = new Date("2026-12-11T03:30:00Z");

describe("decideEntitlement: live and expired periods", () => {
  it("active with a future period end is Pro and carries the expiry", () => {
    const d = decideEntitlement(
      { status: "active", provider: "razorpay", plan_id: "domestic_monthly_199", current_period_end: "2027-01-10T03:30:00Z" },
      NOW
    );
    expect(d).toMatchObject({ isPro: true, reason: "active", isDefinitive: true, status: "active" });
    expect(d.expirationDate).toBe("2027-01-10T03:30:00.000Z");
  });

  it("trialing with a future period end is Pro", () => {
    const d = decideEntitlement(
      { status: "trialing", provider: "razorpay", current_period_end: "2026-12-20T00:00:00Z" },
      NOW
    );
    expect(d.isPro).toBe(true);
    expect(d.reason).toBe("trialing");
  });

  it("active with a period end in the past is Free, not unknown", () => {
    const d = decideEntitlement(
      { status: "active", provider: "razorpay", current_period_end: "2026-12-01T00:00:00Z" },
      NOW
    );
    expect(d).toMatchObject({ isPro: false, reason: "expired", isDefinitive: true, status: "canceled" });
  });

  it("a grace window still open is Pro, and one that closed falls through to Free", () => {
    const open = decideEntitlement(
      { status: "in_grace_period", provider: "razorpay", grace_period_end: "2026-12-15T00:00:00Z", current_period_end: "2026-12-08T00:00:00Z" },
      NOW
    );
    expect(open).toMatchObject({ isPro: true, reason: "grace" });
    expect(open.graceDaysLeft).toBe(4);

    const closed = decideEntitlement(
      { status: "in_grace_period", provider: "razorpay", grace_period_end: "2026-12-09T00:00:00Z", current_period_end: "2026-12-08T00:00:00Z" },
      NOW
    );
    expect(closed.isPro).toBe(false);
    expect(closed.reason).toBe("expired");
  });

  it("canceled, past_due and unpaid are Free", () => {
    for (const status of ["canceled", "past_due", "unpaid"]) {
      const d = decideEntitlement({ status, provider: "razorpay", current_period_end: "2027-01-01T00:00:00Z" }, NOW);
      expect(d.isPro).toBe(false);
      expect(d.reason).toBe("inactive");
    }
  });
});

describe("decideEntitlement: a null period end", () => {
  it("stays Pro for a manual grant, which is how the owner writes them", () => {
    // The production row: provider manual, amount 0, metadata note "manual pro grant cmtest1",
    // status active, current_period_end null. Expiring it would be a regression the owner sees.
    const d = decideEntitlement(
      { status: "active", provider: "manual", plan_id: "domestic_monthly_199", current_period_end: null, grace_period_end: null },
      NOW
    );
    expect(d).toMatchObject({ isPro: true, reason: "perpetual_grant", isDefinitive: true });
    expect(d.expirationDate).toBeUndefined();
  });

  it("stays Pro when there is no provider at all: the older hand-made grants", () => {
    // Six rows in production are active, amount 0, no provider and no period end, from the same
    // 6 December batch as the cmtest1 grant (one of them is the owner's own test account). The public
    // jobs view counts them as paid, so reading them as malformed would make the app and the view
    // disagree about the same user. Same answer as provider 'manual': a perpetual grant.
    for (const provider of [null, undefined, ""]) {
      const d = decideEntitlement({ status: "active", provider, current_period_end: null }, NOW);
      expect(d).toMatchObject({ isPro: true, reason: "perpetual_grant", isDefinitive: true });
      expect(d.expirationDate).toBeUndefined();
    }
    const trialing = decideEntitlement({ status: "trialing", provider: null, current_period_end: null }, NOW);
    expect(trialing).toMatchObject({ isPro: true, reason: "perpetual_grant", isDefinitive: true });
  });

  it("is malformed for a provider that always writes a period end: not Pro, not Free, not definitive", () => {
    for (const provider of ["razorpay", "stripe", "payu"]) {
      const d = decideEntitlement({ status: "active", provider, current_period_end: null }, NOW);
      expect(d.isPro).toBe(false);
      expect(d.reason).toBe("malformed");
      expect(d.status).toBe("unknown");
      expect(d.isDefinitive).toBe(false);
    }
  });

  it("a manual grant that has been canceled is still Free", () => {
    const d = decideEntitlement({ status: "canceled", provider: "manual", current_period_end: null }, NOW);
    expect(d.isPro).toBe(false);
    expect(d.reason).toBe("inactive");
  });
});

describe("decideEntitlement: a missing row", () => {
  it("is unknown to the browser reader, which cannot tell absent from withheld", () => {
    const d = decideEntitlement(null, NOW, "unknown");
    expect(d).toMatchObject({ isPro: false, reason: "no_row", status: "unknown", isDefinitive: false });
  });

  it("is a final Free answer to the server reader, which sees every row", () => {
    const d = decideEntitlement(null, NOW, "free");
    expect(d).toMatchObject({ isPro: false, reason: "no_row", status: "none", isDefinitive: true });
  });
});
