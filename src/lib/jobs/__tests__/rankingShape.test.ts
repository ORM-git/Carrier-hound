import { describe, expect, it } from "vitest";
import { canonicalJson, ladderConfigVersion, RANKING_SHAPE } from "@/lib/jobs/rankingShape";
import { fnv1aHex, MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";
import { LADDER_RUNGS, RELAXED_PILL, RUNG_LABEL, RUNG_RELAXATION, SALARY_FLOOR_LABEL, SALARY_FLOOR_RELAXATION } from "@/lib/jobs/relaxationLadder";

/**
 * The ranked-list cache replays a stored page. It is only safe while the rules that shaped that page are unchanged, so
 * every shaping input is registered in RANKING_SHAPE and hashed into the cache key's cfg- part.
 *
 * The first test is the one that matters in a year's time: the key set is fixed, so a new shaping input (the
 * identical-postings fold, a new rung, a second label table) cannot be added to the ladder without being registered
 * here - and if it is not registered, the cache would keep serving pages marked by the old rules.
 */
describe("RANKING_SHAPE is the complete list of things that shape a ranked page", () => {
  it("has exactly the registered key set, so a new shaping input cannot go unhashed", () => {
    expect(Object.keys(RANKING_SHAPE).sort()).toEqual(
      ["labels", "pill", "relaxations", "rungOrder", "rungs", "salaryFloor", "scoreRevision"]
    );
  });

  it("carries the ladder's own values rather than a copy that can drift", () => {
    expect(RANKING_SHAPE.rungs).toEqual(LADDER_RUNGS);
    expect(RANKING_SHAPE.relaxations).toEqual(RUNG_RELAXATION);
    expect(RANKING_SHAPE.labels).toEqual(RUNG_LABEL);
    expect(RANKING_SHAPE.pill).toBe(RELAXED_PILL);
    expect(RANKING_SHAPE.salaryFloor).toEqual({ relaxation: SALARY_FLOOR_RELAXATION, label: SALARY_FLOOR_LABEL });
    expect(RANKING_SHAPE.scoreRevision).toBe(MATCH_SCORE_VERSION);
  });

  it("tries every rung in the ladder's declared order when all of them are active", () => {
    expect(RANKING_SHAPE.rungOrder).toEqual(LADDER_RUNGS);
  });
});

describe("the version that goes into the cache key", () => {
  const versionOf = (shape: unknown) => fnv1aHex(canonicalJson(shape));

  it("is stable within a process and shaped like the key's other parts", () => {
    const first = ladderConfigVersion();
    expect(first).toBe(ladderConfigVersion());
    // fnv1aHex drops leading zeros, so the width is 1-8 hex characters rather than always 8.
    expect(first).toMatch(/^[0-9a-f]{1,8}$/);
    expect(first).toBe(versionOf(RANKING_SHAPE));
  });

  it("moves when a rung is added, removed or reordered", () => {
    const base = versionOf(RANKING_SHAPE);
    expect(versionOf({ ...RANKING_SHAPE, rungs: [...LADDER_RUNGS, "salary_floor"] })).not.toBe(base);
    expect(versionOf({ ...RANKING_SHAPE, rungs: [...LADDER_RUNGS].reverse() })).not.toBe(base);
    expect(versionOf({ ...RANKING_SHAPE, rungOrder: [...RANKING_SHAPE.rungOrder].reverse() })).not.toBe(base);
  });

  it("moves when a label, the pill or the salary-floor wording changes", () => {
    const base = versionOf(RANKING_SHAPE);
    expect(versionOf({ ...RANKING_SHAPE, labels: { ...RUNG_LABEL, date: "Posted any time" } })).not.toBe(base);
    expect(versionOf({ ...RANKING_SHAPE, pill: "Widened match" })).not.toBe(base);
    expect(versionOf({ ...RANKING_SHAPE, salaryFloor: { relaxation: SALARY_FLOOR_RELAXATION, label: "Pay" } })).not.toBe(base);
  });

  it("moves when the score revision moves, so a page of old numbers is never replayed under a new formula", () => {
    const base = versionOf(RANKING_SHAPE);
    expect(versionOf({ ...RANKING_SHAPE, scoreRevision: MATCH_SCORE_VERSION + 1 })).not.toBe(base);
  });

  it("does not depend on property order, so two processes hash the same object to the same version", () => {
    const reversed = Object.fromEntries(Object.entries(RANKING_SHAPE).reverse());
    expect(versionOf(reversed)).toBe(versionOf(RANKING_SHAPE));
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe('{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}');
  });
});
