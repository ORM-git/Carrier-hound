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
  it("requires the box only for monthly with auto-renew on and no offer", () => {
    for (const row of everyCombination()) {
      const expected = row.planCode === "monthly" && row.isAutoRenewEnabled && !row.hasOffer;
      expect(needsAutoRenewConsent(row), JSON.stringify(row)).toBe(expected);
    }
  });

  it("refuses exactly the rows that need the box and have not been given it", () => {
    const refused = everyCombination().filter((row) => !mayStartAutoRenewCheckout(row));
    expect(refused.map((row) => [row.planCode, row.isAutoRenewEnabled, row.hasOffer, row.consent])).toEqual([
      ["monthly", true, false, false],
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

  it("lets a claimed offer through without the box, because it prices one period only", () => {
    expect(
      mayStartAutoRenewCheckout({ planCode: "monthly", isAutoRenewEnabled: true, hasOffer: true, consent: false })
    ).toBe(true);
  });
});
