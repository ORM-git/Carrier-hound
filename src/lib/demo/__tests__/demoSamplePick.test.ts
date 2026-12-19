// Owner, 19 Dec 2026, 12:11, via main: a chosen category shows its own jobs. He picked Sales in onboarding and the feed
// answered with Engineering; padding a thin demo category with another function's rows would put the same defect on the
// surface that sells the product. So this pins purity, not just "something came back": a category the sample cannot
// cover is a gap to report, never a row from a different field.
import { describe, expect, it } from "vitest";
import { pickFromSample, type DemoSample } from "@/lib/demo/demoSample";

const row = (id: string, category: string) => ({ id, category, postedAt: null, row: { id } });
const sample = (rows: DemoSample["rows"]): DemoSample => ({ version: 1, generatedAt: "2026-12-19T00:00:00.000Z", rows });

describe("the demo picks a category's own rows and nothing else", () => {
  const mixed = sample([
    row("s1", "sales"),
    row("s2", "sales"),
    row("e1", "engineering"),
    row("e2", "engineering"),
    row("e3", "engineering"),
    row("m1", "marketing"),
  ]);

  it("returns only the chosen category's rows", () => {
    expect(pickFromSample(mixed, "engineering", 3).map((r) => r.id)).toEqual(["e1", "e2", "e3"]);
    expect(pickFromSample(mixed, "sales", 3).map((r) => r.id)).toEqual(["s1", "s2"]);
  });

  it("returns fewer than asked rather than topping up from another category", () => {
    const thin = pickFromSample(mixed, "sales", 3);
    expect(thin).toHaveLength(2);
    expect(thin.every((r) => r.category === "sales")).toBe(true);
  });

  it("returns nothing for a category the sample does not carry", () => {
    expect(pickFromSample(mixed, "finance", 3)).toEqual([]);
  });

  it("spreads across categories only when no category was chosen", () => {
    const spread = pickFromSample(mixed, "", 3);
    expect(spread.map((r) => r.category)).toEqual(["sales", "engineering", "marketing"]);
  });

  it("never returns a row from outside the sample", () => {
    expect(pickFromSample(mixed, "engineering", 99).every((r) => mixed.rows.includes(r))).toBe(true);
  });
});
