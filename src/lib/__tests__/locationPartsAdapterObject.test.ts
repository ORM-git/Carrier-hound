import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { placePart } from "../../../scripts/utils/placePart";

/**
 * Owner report, 14 Dec: two Lexlegis cards on /jobs?city=Mumbai read "Mumbai, [object Object], India".
 *
 * Breezy was fixed on its own on 14 Dec (scripts/adapters/breezy.ts flattens location.state), but the same join was
 * still written bare in five other adapters: Comeet, JazzHR, Manatal, BambooHR and SmartRecruiters. Comeet's shape
 * produces the reported string exactly - city, then the state object, then country, joined with ", ".
 */
describe("a place field that is an object never reaches the stored location", () => {
  it("flattens the object shapes the boards send", () => {
    expect(placePart("Mumbai")).toBe("Mumbai");
    expect(placePart({ id: "MH", name: "Maharashtra" })).toBe("Maharashtra");
    expect(placePart({ id: "MH" })).toBe("MH");
    expect(placePart({ code: "IN" })).toBe("IN");
    expect(placePart({ province: "Ontario" })).toBe("Ontario");
    expect(placePart("")).toBeUndefined();
    expect(placePart(null)).toBeUndefined();
    expect(placePart(undefined)).toBeUndefined();
    expect(placePart({})).toBeUndefined();
    expect(placePart(true)).toBeUndefined();
    expect(placePart([1, 2])).toBeUndefined();
  });

  it("builds Comeet's reported location as a place, not as an object", () => {
    // The exact shape of the reported row: city string, state object, country string.
    const loc = { city: "Mumbai", state: { id: "MH", name: "Maharashtra" }, country: "India" };
    const parts = [placePart(loc.city) || placePart((loc as any).name), placePart(loc.state), placePart(loc.country)]
      .filter((p): p is string => Boolean(p));
    const location = [...new Set(parts)].join(", ");
    expect(location).toBe("Mumbai, Maharashtra, India");
    expect(location).not.toContain("[object Object]");
  });

  it("every adapter that joins a city, a state and a country routes each part through placePart", () => {
    // The guard against the class, not just the instance: a new adapter that writes the bare join fails here.
    const files = ["bamboohr", "comeet", "jazzhr", "manatal", "smartrecruiters", "breezy"];
    for (const name of files) {
      const src = readFileSync(`scripts/adapters/${name}.ts`, "utf8");
      const bareJoins = src.match(/\[\s*[a-zA-Z0-9_?.]*(city)[^;\n]*?(state|region|province)[^;\n]*?(country)[^;\n]*?\]\s*\.filter\(Boolean\)/gi) || [];
      expect({ adapter: name, bareJoins }).toEqual({ adapter: name, bareJoins: [] });
      expect(src).toMatch(/placePart|placeName/);
    }
  });
});
