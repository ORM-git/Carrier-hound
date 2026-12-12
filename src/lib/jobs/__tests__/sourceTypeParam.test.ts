import { describe, it, expect } from "vitest";
import { parseSourceTypeParam } from "../sourceTypeParam";

describe("parseSourceTypeParam", () => {
  it("accepts the three values the UI offers, case and spaces included", () => {
    expect(parseSourceTypeParam("ats")).toEqual({ kind: "ok", value: "ats" });
    expect(parseSourceTypeParam(" Direct ")).toEqual({ kind: "ok", value: "direct" });
    expect(parseSourceTypeParam("AGGREGATOR")).toEqual({ kind: "ok", value: "aggregator" });
  });

  it("treats absent, empty and 'all' as no filter", () => {
    for (const v of [null, undefined, "", "   ", "all", "ALL"]) expect(parseSourceTypeParam(v)).toEqual({ kind: "none" });
  });

  it("reports anything else as unknown, so the route can answer 400 instead of an empty feed", () => {
    // Live 12 Dec: sourceType=employer answered 200 with zero rows, which reads as "nothing matches".
    expect(parseSourceTypeParam("employer")).toEqual({ kind: "unknown", raw: "employer" });
    expect(parseSourceTypeParam("feed")).toEqual({ kind: "unknown", raw: "feed" });
  });
});
