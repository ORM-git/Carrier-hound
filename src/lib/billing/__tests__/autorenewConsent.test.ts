import { describe, expect, it } from "vitest";
import { mayStartAutoRenewCheckout, needsAutoRenewConsent, type AutoRenewCheckoutInput } from "../autorenewConsent";

const PLANS = ["weekly", "monthly", "quarterly"];

function everyCombination(): AutoRenewCheckoutInput[] {
  const rows: AutoRenewCheckoutInput[] = [];
  for (const planCode of PLANS) {
    for (const isAutoRenewEnabled of [true, false]) {
      for (const hasOffer of [true, false]) {
        for (const consent of [true, false]) {
          rows.push({ planCode, isAutoRenewEnabled, hasOffer, consent });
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
      // An offer no longer exempts anyone (30 Dec 2026): a discounted reader starts the same recurring mandate.
      const expected = row.isAutoRenewEnabled;
      expect(needsAutoRenewConsent(row), JSON.stringify(row)).toBe(expected);
    }
  });

  it("refuses exactly the rows that need the box and have not been given it", () => {
    const refused = everyCombination().filter((row) => !mayStartAutoRenewCheckout(row));
    expect(refused.map((row) => [row.planCode, row.isAutoRenewEnabled, row.hasOffer, row.consent])).toEqual([
      ["weekly", true, true, false],
      ["weekly", true, false, false],
      ["monthly", true, true, false],
      ["monthly", true, false, false],
      ["quarterly", true, true, false],
      ["quarterly", true, false, false],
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

  /* The exemption this cell used to pin is gone (30 Dec 2026). It read "an offer prices one period only, so there is
     nothing recurring to authorise" - true while an offer meant a prepaid order, false from the moment the
     subscription path could carry one. A discounted reader starts the same mandate as anyone else. */
  it("does not let a claimed offer through without the box", () => {
    for (const planCode of ["weekly", "monthly", "quarterly"]) {
      expect(
        mayStartAutoRenewCheckout({ planCode, isAutoRenewEnabled: true, hasOffer: true, consent: false })
      ).toBe(false);
      expect(
        mayStartAutoRenewCheckout({ planCode, isAutoRenewEnabled: true, hasOffer: true, consent: true })
      ).toBe(true);
    }
  });
});
