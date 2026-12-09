import { describe, expect, it } from "vitest";
import { COUNTRY_EQUALITY_FLAG, countryFilter, getCountryFilterClause } from "@/lib/countries";

describe("countryFilter", () => {
  it("keeps today's OR clause when the flag is off", () => {
    const f = countryFilter("IN", false);
    expect(f).toEqual({ kind: "or", expr: getCountryFilterClause("IN") });
    if (f.kind === "or") expect(f.expr).toContain("location.ilike.%India%");
  });

  it("uses plain equality when the flag is on, which is what the composite index serves", () => {
    expect(countryFilter("IN", true)).toEqual({ kind: "eq", code: "IN" });
    expect(countryFilter("in", true)).toEqual({ kind: "eq", code: "IN" });
    expect(countryFilter("  gb  ", true)).toEqual({ kind: "eq", code: "GB" });
  });

  it("falls back to equality for a code with no display name, flag on or off", () => {
    expect(countryFilter("ZZ", false)).toEqual({ kind: "eq", code: "ZZ" });
    expect(countryFilter("ZZ", true)).toEqual({ kind: "eq", code: "ZZ" });
  });

  it("does not depend on the flag name drifting", () => {
    expect(COUNTRY_EQUALITY_FLAG).toBe("CM_COUNTRY_EQUALITY_ONLY");
  });
});
