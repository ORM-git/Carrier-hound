import { describe, it, expect } from "vitest";
import { industryFit } from "../industryFit";

// The Industry match bar: 100 / 0 / unknown, and a label that says what the number measures (the reader's selected
// industries, not their employment history).

describe("industryFit", () => {
  it("scores a match at 100 and a different sector at 0", () => {
    expect(industryFit("healthcare", ["healthcare", "ai-ml"])).toMatchObject({ verdict: "match", score: 100, label: "Healthcare & Hospitals" });
    expect(industryFit("logistics", ["healthcare"])).toMatchObject({ verdict: "different", score: 0 });
  });

  it("is unknown, never 0, when the company has no industry", () => {
    expect(industryFit(null, ["healthcare"])).toMatchObject({ verdict: "unknown", score: null, basis: "selected-industries" });
  });

  it("is unknown when the reader has selected no industries", () => {
    expect(industryFit("healthcare", [])).toMatchObject({ verdict: "unknown", score: null, basis: "none" });
  });

  it("ignores junk ids on both sides", () => {
    expect(industryFit("MNC_BIGTECH", ["healthcare"])).toMatchObject({ verdict: "unknown", industry: null });
    expect(industryFit("healthcare", ["healthcare", "bogus"])).toMatchObject({ verdict: "match", score: 100 });
  });
});
