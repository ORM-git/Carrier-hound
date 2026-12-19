/**
 * Country names are matched as whole words, and a US state in a location's tail wins.
 *
 * The helper this pins (normalizeUserCountries) matched country names by raw substring: `lower.includes("india")` is
 * true of "Indianapolis", and `lower.includes("mexico")` is true of "New Mexico". Measured directly on 19 Dec:
 *
 *   "Indianapolis, Indiana"   -> ["IN"]  (India)
 *   "Albuquerque, New Mexico" -> ["MX"]  (Mexico)
 *   "Indiana"                 -> ["IN"]
 *
 * The recommended route calls this helper for a reader's saved locations, so a US location could resolve to the wrong
 * country. These are the cases that must not come back.
 */
import { describe, expect, it } from "vitest";
import { normalizeUserCountries } from "../eligibility";

const codes = (location: string) => normalizeUserCountries([location]).codes;

describe("a country name is a whole word, never a substring", () => {
  it("does not read a US city-plus-state string as the country inside it", () => {
    expect(codes("Indianapolis, Indiana")).toEqual(["US"]);
    expect(codes("Albuquerque, New Mexico")).toEqual(["US"]);
    expect(codes("Wilmington, Delaware")).toEqual(["US"]);
    expect(codes("Atlanta, Georgia")).toEqual(["US"]);
    expect(codes("Santa Fe, New Mexico, United States")).toEqual(["US"]);
  });

  it("does not read a bare state name as the country it is a prefix of", () => {
    // "Indiana" contains "india"; it is not India and it is not a country at all.
    expect(codes("Indiana")).toEqual([]);
    expect(codes("Indiana")).not.toContain("IN");
  });

  it("still resolves the country itself, however it is written", () => {
    expect(codes("India")).toEqual(["IN"]);
    expect(codes("IN")).toEqual(["IN"]);
    expect(codes("Mumbai, India")).toEqual(["IN"]);
    expect(codes("India (IN)")).toEqual(["IN"]);
    expect(codes("Remote - India")).toEqual(["IN"]);
    expect(codes("Mexico")).toEqual(["MX"]);
    expect(codes("Mexico City, Mexico")).toEqual(["MX"]);
    expect(codes("Germany")).toEqual(["DE"]);
    expect(codes("United States of America")).toEqual(["US"]);
  });

  it("leaves a name that is both a state and a country exactly as it was", () => {
    // "Georgia" is genuinely ambiguous. This pins today's answer rather than endorsing it: changing it is a product
    // decision, and the point of this cut is to stop the false positives, not to re-decide the arguable cases.
    expect(codes("Georgia")).toEqual(["GE"]);
  });

  it("keeps a location it cannot resolve as its own display name", () => {
    expect(normalizeUserCountries(["New York"]).codes).toEqual([]);
    expect(normalizeUserCountries(["New York"]).names).toEqual(["New York"]);
  });
});
