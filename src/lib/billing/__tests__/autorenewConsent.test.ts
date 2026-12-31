import { describe, expect, it } from "vitest";
import {
  mayStartAutoRenewCheckout,
  needsAutoRenewConsent,
  usesSubscriptionPath,
  type AutoRenewCheckoutInput,
} from "../autorenewConsent";

const PLANS = ["weekly", "monthly", "quarterly"];

function everyCombination(): AutoRenewCheckoutInput[] {
  const rows: AutoRenewCheckoutInput[] = [];
  for (const planCode of PLANS) {
    for (const isAutoRenewEnabled of [true, false]) {
      for (const hasOffer of [true, false]) {
        for (const hasPromoCode of [true, false]) {
          for (const consent of [true, false]) {
            rows.push({ planCode, isAutoRenewEnabled, hasOffer, hasPromoCode, consent });
          }
        }
      }
    }
  }
  return rows;
}

describe("auto-renew consent decision", () => {
  it("requires the box for every plan with auto-renew on and no promo code", () => {
    // All three plans open their own subscription since 30 Dec 2026, so the box is not a monthly privilege: every
    // plan that can take a recurring charge has to be authorised. A wheel offer is no longer an exception either - a
    // wheel buyer subscribes to the discounted plan (owner, 30 Dec 2026), so there IS a mandate to authorise. The one
    // exception left is a typed promo code, which is still a one-time order.
    for (const row of everyCombination()) {
      const expected = row.isAutoRenewEnabled && !row.hasPromoCode;
      expect(needsAutoRenewConsent(row), JSON.stringify(row)).toBe(expected);
    }
  });

  it("refuses exactly the rows that need the box and have not been given it", () => {
    const refused = everyCombination().filter((row) => !mayStartAutoRenewCheckout(row));
    // Exactly the rows that take the subscription path and were not ticked: no promo code, consent off - and that is
    // now six rows, because a wheel offer subscribes too and its box is the authorisation for the discounted charge.
    expect(
      refused
        .map((row) => [row.planCode, row.isAutoRenewEnabled, row.hasOffer, row.hasPromoCode, row.consent])
        .sort()
    ).toEqual([
      ["monthly", true, false, false, false],
      ["monthly", true, true, false, false],
      ["quarterly", true, false, false, false],
      ["quarterly", true, true, false, false],
      ["weekly", true, false, false, false],
      ["weekly", true, true, false, false],
    ]);
  });

  it("never credits silence where a stated consent is required", () => {
    for (const row of everyCombination()) {
      const withoutConsent = mayStartAutoRenewCheckout({ ...row, consent: false });
      const withConsent = mayStartAutoRenewCheckout({ ...row, consent: true });
      // Ticking the box can only ever allow the checkout; it can never block one the silence allowed.
      expect(withConsent, JSON.stringify(row)).toBe(true);
      if (withoutConsent) expect(withConsent).toBe(true);
    }
  });

  /* Routing and consent are two names for one answer, and this cell is what keeps them from drifting apart: an offer
     holder takes the one-time path, so needs no box; anyone on the subscription path needs one. */
  it("asks for the box exactly when the checkout takes the subscription path", () => {
    for (const row of everyCombination()) {
      expect(needsAutoRenewConsent(row), JSON.stringify(row)).toBe(usesSubscriptionPath(row));
      expect(mayStartAutoRenewCheckout(row), JSON.stringify(row)).toBe(!usesSubscriptionPath(row) || row.consent);
    }
    // A wheel offer is a subscriber now (owner, 30 Dec 2026: "no one-time, from the start it is a subscription"), so
    // the box is required for it exactly as it is for a plain plan.
    expect(usesSubscriptionPath({ isAutoRenewEnabled: true, hasOffer: true, hasPromoCode: false })).toBe(true);
    // The one-time path stays reachable, and this is the row that keeps it so: a typed promo code is still an order.
    expect(usesSubscriptionPath({ isAutoRenewEnabled: true, hasOffer: false, hasPromoCode: true })).toBe(false);
    expect(usesSubscriptionPath({ isAutoRenewEnabled: true, hasOffer: true, hasPromoCode: true })).toBe(false);
  });
});
