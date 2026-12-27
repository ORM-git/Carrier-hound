import { describe, expect, it } from "vitest";
import { countriesFromAggregate } from "../countryCatalog";

describe("countriesFromAggregate", () => {
  it("offers what the data holds, most jobs first, and never the XX sentinel", () => {
    const list = countriesFromAggregate({
      US: { total: 367_556, name: "United States" },
      IN: { total: 31_186, name: "India" },
      XX: { total: 23_500, name: "Unknown" },
      ZZ: { total: 0, name: "Nowhere" },
    });
    expect(list.map((c) => c.code)).toEqual(["US", "IN"]);
    expect(list[0]).toEqual({ code: "US", name: "United States", count: 367_556 });
  });

  it("a cold cache yields nothing, so the route answers its static fallback", () => {
    expect(countriesFromAggregate(null)).toEqual([]);
    expect(countriesFromAggregate({})).toEqual([]);
  });
});
