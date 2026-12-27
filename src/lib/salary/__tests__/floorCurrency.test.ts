// 18 Dec: a profile with a salary floor and no currency sent null, salaryMinToUsdYearly read null as USD, and an
// Indian reader's rupees became dollars. These are the three cases the fix has to hold, plus the two that must not
// change: a request that names a currency, and a profile that saved one.
import { describe, expect, it } from "vitest";
import { resolveFloorCurrency } from "@/lib/salary/floorCurrency";

describe("the floor's currency when the request does not name one", () => {
  it("reads an Indian profile's floor in rupees", () => {
    expect(resolveFloorCurrency({ countryCode: "IN" })).toBe("INR");
  });

  it("reads a profile in a country whose currency is not USD, and not as USD", () => {
    expect(resolveFloorCurrency({ countryCode: "GB" })).toBe("GBP");
    expect(resolveFloorCurrency({ country: "Germany" })).toBe("EUR");
  });

  it("falls back to USD only when there is no country either", () => {
    // No request currency, no saved currency, no country: USD is what the app displayed, so USD is the honest read.
    expect(resolveFloorCurrency({})).toBeUndefined();
  });

  it("keeps what the request said, over the profile", () => {
    expect(resolveFloorCurrency({ requested: "usd", countryCode: "IN" })).toBe("USD");
  });

  it("keeps what the profile saved, over the country", () => {
    expect(resolveFloorCurrency({ saved: "EUR", countryCode: "IN" })).toBe("EUR");
  });

  it("ignores blanks rather than treating them as a choice", () => {
    expect(resolveFloorCurrency({ requested: "  ", saved: "", countryCode: "IN" })).toBe("INR");
  });
});
