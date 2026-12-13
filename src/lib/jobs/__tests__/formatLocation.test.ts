import { describe, expect, it } from "vitest";
import { formatJobLocation } from "@/lib/jobs/formatLocation";

// Every string below is a real active row from jobs, not a hand-written example. Source: smartrecruiters, the one
// source that sends "City, RegionCode, countrycode" with the country lowercased (33,549 of the 33,565 rows that
// carry the shape, across US 8,173, FR 4,196, GB 2,510, IN 2,503, DE 1,882 and more).
describe("formatJobLocation: a real SmartRecruiters location, made readable", () => {
  it("expands the trailing lowercase country code", () => {
    expect(formatJobLocation("Bhubaneswar, OD, in")).toBe("Bhubaneswar, Odisha, India");
    expect(formatJobLocation("Pune, Maharashtra, in")).toBe("Pune, Maharashtra, India");
    expect(formatJobLocation("Aberdare, Wales, gb")).toBe("Aberdare, Wales, United Kingdom");
    expect(formatJobLocation("Adelaide Airport, SA, au")).toBe("Adelaide Airport, SA, Australia");
  });

  it("expands a region code only where a table exists, and leaves the others as written", () => {
    expect(formatJobLocation("Bengaluru, KA, in")).toBe("Bengaluru, Karnataka, India");
    // No region table for the US: "TX" would be a state, but guessing one is how a correct string becomes a wrong one.
    expect(formatJobLocation("Austin, TX, us")).toBe("Austin, TX, United States");
  });

  it("collapses a repeated segment", () => {
    // The repeated segment is dropped, not normalised: "Delhi, Delhi, India" would say Delhi twice.
    expect(formatJobLocation("Delhi, DELHI, in")).toBe("Delhi, India");
    expect(formatJobLocation("Noida, Uttar Pradesh, UTTAR PRADESH, in")).toBe("Noida, Uttar Pradesh, India");
    expect(formatJobLocation("Ota, Tokyo, Tokyo, jp")).toBe("Ota, Tokyo, Japan");
  });

  it("leaves a string alone when the trailing token is not a code it knows", () => {
    for (const raw of ["Austin, TX", "Berlin, zz", "Gurugram, HR, India", "Remote", "", "San Francisco"]) {
      expect(formatJobLocation(raw)).toBe(raw);
    }
  });

  it("leaves the shapes it was not written for untouched", () => {
    // Uppercased trailing token: a country code and a US state code are indistinguishable there.
    expect(formatJobLocation("London, England, GB")).toBe("London, England, GB");
    expect(formatJobLocation("1401-G-India: DLF Commercial Building 3, Phase V, Gurugram")).toBe(
      "1401-G-India: DLF Commercial Building 3, Phase V, Gurugram",
    );
  });

  it("does not invent a country for an unknown suffix", () => {
    expect(formatJobLocation("Somewhere, xx")).toBe("Somewhere, xx");
  });
});
