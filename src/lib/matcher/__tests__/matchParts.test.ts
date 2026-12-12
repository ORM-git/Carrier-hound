import { describe, expect, it } from "vitest";
import { cardMatchParts, detailMatchParts, matchExplanation } from "@/lib/matcher/matchParts";

const b = { role: 100, level: 100, location: 0, jobType: 0, recency: 35 };

describe("one place names the parts (owner, 12 Dec)", () => {
  it("the card shows three parts and the detail five, from the same numbers", () => {
    expect(cardMatchParts(b)!.map((p) => p.label)).toEqual(["Skills and role", "Experience level", "Location"]);
    expect(detailMatchParts(b)!.map((p) => p.label)).toEqual(["Skills and role", "Experience level", "Location", "Job type", "Freshness"]);
    expect(cardMatchParts(b)![0].value).toBe(detailMatchParts(b)![0].value);
  });

  it("the explanation is built from the same parts the surface renders", () => {
    expect(matchExplanation(cardMatchParts(b))).toBe("skills and role 100%, experience level 100%, location off");
  });

  it("a part at zero reads off, never 0%", () => {
    expect(matchExplanation(cardMatchParts({ role: 0, level: 0, location: 0, jobType: 0, recency: 0 })))
      .toBe("skills and role off, experience level off, location off");
  });

  it("no breakdown, no parts and no sentence - never a made-up line", () => {
    expect(cardMatchParts(null)).toBeNull();
    expect(detailMatchParts(undefined)).toBeNull();
    expect(matchExplanation(null)).toBe("");
  });

  it("values are clamped to 0-100 and rounded, so a surface cannot print 101% or 66.6%", () => {
    const parts = cardMatchParts({ role: 101.4, level: -3, location: 66.6, jobType: 0, recency: 0 })!;
    expect(parts.map((p) => p.value)).toEqual([100, 0, 67]);
  });
});
