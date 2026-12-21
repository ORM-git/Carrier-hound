import { describe, it, expect } from "vitest";
import { GRACE_CAP_MS, softGraceMs, strictCapMs } from "../queryBudget";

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

// The grace the cap gets before the read is abandoned (21 Dec). These cells pin the arithmetic for the same reason the
// ones above do: the behaviour is covered by the route's cells, and the number that decides whether a late read is
// served or thrown away is derived here.
describe("the soft-deadline grace is bounded three ways, and zero means today's behaviour", () => {
  const BUDGET = 6_200;
  const RESERVE = 2_066;
  const DEADLINE = 6_200;

  it("the live request gets the full 1,000ms: reserve and deadline both have room", () => {
    // 4,134ms cap spent, 2,066ms of budget left, so the cap binds - not the reserve, not the deadline.
    expect(softGraceMs({ reserveMs: RESERVE, responseDeadline: DEADLINE, now: 4_134 })).toBe(1_000);
    expect(GRACE_CAP_MS).toBe(1_000);
  });

  it("a spent reserve gives zero, which is today's behaviour: abort at the cap, not a longer wait", () => {
    expect(softGraceMs({ reserveMs: 0, responseDeadline: DEADLINE, now: 4_134 })).toBe(0);
  });

  it("a deadline already passed gives zero rather than a negative wait", () => {
    expect(softGraceMs({ reserveMs: RESERVE, responseDeadline: DEADLINE, now: DEADLINE })).toBe(0);
    expect(softGraceMs({ reserveMs: RESERVE, responseDeadline: DEADLINE, now: DEADLINE + 50 })).toBe(0);
  });

  it("a deadline with less room than the cap binds before the cap does", () => {
    expect(softGraceMs({ reserveMs: RESERVE, responseDeadline: DEADLINE, now: DEADLINE - 250 })).toBe(250);
  });

  it("cap plus grace stays inside the budget the cap was derived from", () => {
    const cap = strictCapMs({ ceilingMs: BUDGET - RESERVE, tierBudgetMs: BUDGET - RESERVE });
    const grace = softGraceMs({ reserveMs: RESERVE, responseDeadline: DEADLINE, now: cap });
    // 4,134 + 1,000 = 5,134 against a 6,200 budget: the grace comes out of the reserve, it does not add to it.
    expect(cap + grace).toBeLessThanOrEqual(BUDGET);
    expect(cap + grace).toBe(5_134);
  });
});
