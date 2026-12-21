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

  it("the live numbers give the tier budget, 4,134 - not the 2,634 the subtraction produced, nor a typed 3,500", () => {
    expect(BUDGET).toBe(6_200);
    expect(RESERVE).toBe(2_066);
    expect(TIER).toBe(4_134);
    expect(FLOOR).toBe(1_500);
    // What it used to be, kept as the number this cell is about: min(ceiling, tier, tier - floor).
    expect(Math.min(3_500, TIER, TIER - FLOOR)).toBe(2_634);
    // And the typed 3,500 that replaced it, which sat exactly on the measured read and answered 7 of 12 reads with
    // nothing. The ceiling is the tier budget now.
    expect(strictCapMs({ ceilingMs: TIER, tierBudgetMs: TIER })).toBe(4_134);
  });

  it("the measured reads sit inside the cap, both the 2,640ms sample and the 3,505ms one", () => {
    // Two live failures in one line each: a pool at 2,638-2,640ms capped at 2,634, and the SF query at 3,430-3,505ms
    // capped at 3,500 - both fired inside their own variance.
    const cap = strictCapMs({ ceilingMs: TIER, tierBudgetMs: TIER });
    expect(2_640).toBeLessThan(cap);
    expect(3_505).toBeLessThan(cap);
    expect(3_505).toBeGreaterThan(Math.min(3_500, TIER, TIER - FLOOR));
  });

  it("the invariant holds exactly: the cap cannot outlive the tier, and cap + reserve is the whole budget", () => {
    const cap = strictCapMs({ ceilingMs: TIER, tierBudgetMs: TIER });
    expect(cap).toBeLessThanOrEqual(TIER);
    // 4,134 + 2,066 = 6,200. Exactly the budget, not under it - which is why 4,500 was not an option: 4,500 + 2,066
    // would be 6,566 against a 6,200 budget.
    expect(cap + RESERVE).toBe(BUDGET);
    expect(4_500 + RESERVE).toBeGreaterThan(BUDGET);
  });

  it("a smaller budget still cannot produce a cap larger than its tier", () => {
    // A 1,200ms deadline (tests, or a short ceiling): budget 900 -> reserve 300 -> tier 600, so the cap follows down.
    const budget = 1_200 - 300;
    const tier = budget - Math.min(2_500, Math.floor(budget / 3));
    expect(tier).toBe(600);
    expect(strictCapMs({ ceilingMs: tier, tierBudgetMs: tier })).toBe(600);
    // And the 400ms floor still stops a degenerate budget from producing a zero cap.
    expect(strictCapMs({ ceilingMs: 100, tierBudgetMs: 100 })).toBe(400);
  });
});
