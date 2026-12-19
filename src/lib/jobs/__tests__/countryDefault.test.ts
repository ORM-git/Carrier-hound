// Owner, 19 Dec 2026, 12:25: "Kardoo india" - a reader who picks no country reads India. The order of the three rules
// is the behaviour: request, then the account's saved country, then the default.
import { describe, expect, it } from "vitest";
import { countryFromRequest, defaultCountryCode, DEFAULT_COUNTRY_CODE } from "@/lib/jobs/countryDefault";

describe("the country default", () => {
  it("is India", () => {
    expect(DEFAULT_COUNTRY_CODE).toBe("IN");
  });

  it("never overrides a country the request named", () => {
    for (const search of ["?country=US", "?countryCode=US", "?country_code=US"]) {
      expect(countryFromRequest(search)).toBe("US");
      expect(defaultCountryCode(search, null)).toBe("");
    }
  });

  it("never overrides a country the account saved", () => {
    expect(defaultCountryCode("", "US")).toBe("");
    expect(defaultCountryCode("", "AE")).toBe("");
  });

  it("applies when neither named one", () => {
    expect(defaultCountryCode("", null)).toBe("IN");
    expect(defaultCountryCode("", undefined)).toBe("IN");
    expect(defaultCountryCode("", "")).toBe("IN");
    expect(defaultCountryCode("?category=sales", "")).toBe("IN");
  });
});
