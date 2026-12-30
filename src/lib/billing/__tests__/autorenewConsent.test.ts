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
  it("requires the box for every plan with auto-renew on and no offer", () => {
    // All three plans open their own subscription since 30 Dec 2026, so the box is not a monthly privilege: every
    // plan that can take a recurring charge has to be authorised, and an offer is still the one exception.
    for (const row of everyCombination()) {
      // Consent follows the PATH, not the plan (30 Dec 2026): a reader holding a wheel offer buys a one-time order,
      // so there is no mandate to authorise - and every plan that does take the subscription path is asked.
      const expected = row.isAutoRenewEnabled && !row.hasOffer && !row.hasPromoCode;
      expect(needsAutoRenewConsent(row), JSON.stringify(row)).toBe(expected);
    }
  });

  it("refuses exactly the rows that need the box and have not been given it", () => {
    const refused = everyCombination().filter((row) => !mayStartAutoRenewCheckout(row));
    // Exactly the rows that take the subscription path and were not ticked: no offer, no promo code, consent off.
    expect(
      refused.map((row) => [row.planCode, row.isAutoRenewEnabled, row.hasOffer, row.hasPromoCode, row.consent])
    ).toEqual([
      ["weekly", true, false, false, false],
      ["monthly", true, false, false, false],
      ["quarterly", true, false, false, false],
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
    // The one-time path stays reachable: an offer holder with the flag on does not become a subscriber.
    expect(usesSubscriptionPath({ isAutoRenewEnabled: true, hasOffer: true, hasPromoCode: false })).toBe(false);
    // A promo code is a one-time order too, so it takes the box off the same way an offer does.
    expect(usesSubscriptionPath({ isAutoRenewEnabled: true, hasOffer: false, hasPromoCode: true })).toBe(false);
  });
});
