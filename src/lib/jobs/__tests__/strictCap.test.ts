import { describe, it, expect } from "vitest";
import { strictCapMs } from "../queryBudget";

// The cap that collapsed a live page to one row (21 Dec). These cells pin the arithmetic, not the behaviour: the
// route's own cells cover what a capped pool serves, and this one exists because every behavioural cell passed while
// the derived number sat 4ms under the pool it was meant to clear.
describe("the strict pool cap is a ceiling, not a subtraction", () => {
  // The live request: 6,500ms deadline, 300ms assembly margin, so the query budget is 6,200.
  const BUDGET = 6_500 - 300;
  const RESERVE = Math.min(2_500, Math.floor(BUDGET / 3));
  const TIER = BUDGET - RESERVE;
  const FLOOR = Math.min(1_500, Math.floor(BUDGET / 4));

  it("the live numbers give 3,500, not the 2,634 the subtraction produced", () => {
    expect(BUDGET).toBe(6_200);
    expect(RESERVE).toBe(2_066);
    expect(TIER).toBe(4_134);
    expect(FLOOR).toBe(1_500);
    // What it used to be, kept as the number this cell is about: min(ceiling, tier, tier - floor).
    expect(Math.min(3_500, TIER, TIER - FLOOR)).toBe(2_634);
    expect(strictCapMs({ ceilingMs: 3_500, tierBudgetMs: TIER })).toBe(3_500);
  });

  it("a capped pool at 2,640ms - the measured read - is inside the cap", () => {
    // The live failure in one line: a pool that answers at 2,638-2,640ms was capped at 2,634 and timed out.
    expect(2_640).toBeLessThan(strictCapMs({ ceilingMs: 3_500, tierBudgetMs: TIER }));
    expect(2_640).toBeGreaterThan(Math.min(3_500, TIER, TIER - FLOOR));
  });

  it("the invariant holds: the cap cannot outlive the tier, and the reserve still buys the fallback", () => {
    const cap = strictCapMs({ ceilingMs: 3_500, tierBudgetMs: TIER });
    expect(cap).toBeLessThanOrEqual(TIER);
    expect(cap + RESERVE).toBeLessThanOrEqual(BUDGET);
  });

  it("a smaller budget still cannot produce a cap larger than its tier", () => {
    // A 1,200ms deadline (tests, or a short ceiling): budget 900 -> reserve 300 -> tier 600, so the cap follows down.
    const budget = 1_200 - 300;
    const tier = budget - Math.min(2_500, Math.floor(budget / 3));
    expect(tier).toBe(600);
    expect(strictCapMs({ ceilingMs: 3_500, tierBudgetMs: tier })).toBe(600);
    // And the 400ms floor still stops a degenerate budget from producing a zero cap.
    expect(strictCapMs({ ceilingMs: 3_500, tierBudgetMs: 100 })).toBe(400);
  });
});
