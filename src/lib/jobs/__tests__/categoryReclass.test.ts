import { describe, it, expect } from "vitest";
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";
import { isNamedCategory, planMoves, NAMED_SLUGS } from "@/lib/jobs/categoryReclass";

const classify = (title: string) => {
  if (/physical therapist/i.test(title)) return "healthcare";
  if (/account executive/i.test(title)) return "sales";
  if (/cost manager/i.test(title)) return "other";
  if (/program manager/i.test(title)) return "program-management";
  return "devops";
};

describe("the hold on 'other'", () => {
  // `other` is a canonical slug, so the hold cannot be "not in CANONICAL_CATEGORIES": that reads true for `other` and
  // would write the unknown bucket under a flag that says it held it. This test is the regression for that bug.
  it("other is a canonical category and is still not a named one", () => {
    expect(CANONICAL_CATEGORIES.some((c) => c.slug === "other")).toBe(true);
    expect(NAMED_SLUGS.has("other")).toBe(false);
    expect(isNamedCategory("other")).toBe(false);
    expect(isNamedCategory("healthcare")).toBe(true);
  });

  it("--only-named writes the named moves and holds the unknown bucket", () => {
    const rows = [
      { id: "1", title: "Physical Therapist", category: "devops" },
      { id: "2", title: "Cost Manager EMEA", category: "devops" },
      { id: "3", title: "Account Executive", category: "devops" },
    ];
    const plan = planMoves(rows, { from: "devops", onlyNamed: true, classify });
    expect(plan.moves.map((m) => `${m.id}:${m.to}`)).toEqual(["1:healthcare", "3:sales"]);
    expect(plan.held).toBe(1);
    expect(plan.intoOther).toBe(0);
  });

  it("without the hold the same row is a move, so the hold is what stops it and not the classifier", () => {
    const rows = [{ id: "2", title: "Cost Manager EMEA", category: "devops" }];
    const plan = planMoves(rows, { from: "devops", classify });
    expect(plan.moves).toHaveLength(1);
    expect(plan.intoOther).toBe(1);
  });

  it("a row the classifier agrees with is not a move", () => {
    const rows = [{ id: "9", title: "Senior DevOps Engineer", category: "devops" }];
    const plan = planMoves(rows, { from: "devops", onlyNamed: true, classify });
    expect(plan.moves).toHaveLength(0);
    expect(plan.unchanged).toBe(1);
  });
});
