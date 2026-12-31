import { describe, expect, it } from "vitest";
import { usesSubscriptionPath } from "../autorenewConsent";

describe("which checkouts open a subscription", () => {
  it.each([
    // auto-renew, promo code, subscription
    [true, false, true],
    [true, true, false], // a typed promo code is a one-time order
    [false, false, false],
    [false, true, false],
  ])("auto-renew %s, promo code %s: %s", (isAutoRenewEnabled, hasPromoCode, expected) => {
    expect(usesSubscriptionPath({ isAutoRenewEnabled, hasPromoCode })).toBe(expected);
  });
});
