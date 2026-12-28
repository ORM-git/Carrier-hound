/**
 * Row 196: the chip printed a dollar sign for a rupee floor.
 *
 * The request carried salaryMinCurrency=INR and the server read the floor as rupees; the page resolved the display
 * currency from the profile and country alone, so 1200000 came out as "$1200k+". The cell below is the row's own
 * numbers: the same request must resolve to INR, and the label it produces must be the lakh one.
 */
import { describe, expect, it } from "vitest";
import { floorCurrencyFromRequest } from "@/lib/salary/floorCurrency";
import { salaryFloorLabel } from "@/lib/jobs/filterValueLabels";

describe("floorCurrencyFromRequest", () => {
  it("reads the currency the request carried over the profile's", () => {
    expect(floorCurrencyFromRequest("?salaryMin=1200000&salaryMinCurrency=INR", { saved: "USD" })).toBe("INR");
  });

  it("accepts the older salaryCurrency name", () => {
    expect(floorCurrencyFromRequest("?salaryMinCurrency=&salaryCurrency=inr", { countryCode: "US" })).toBe("INR");
  });

  it("falls back to the profile, then the country, when the request names none", () => {
    expect(floorCurrencyFromRequest("?salaryMin=1200000", { saved: "GBP", countryCode: "IN" })).toBe("GBP");
    expect(floorCurrencyFromRequest("", { countryCode: "IN" })).toBe("INR");
  });

  it("labels the row's floor in the currency it was applied in", () => {
    const resolved = floorCurrencyFromRequest("?salaryMin=1200000&salaryMinCurrency=INR", { saved: "USD" });
    expect(salaryFloorLabel(1200000, resolved).replace("/year", "")).toBe("₹12L+");
  });
});
