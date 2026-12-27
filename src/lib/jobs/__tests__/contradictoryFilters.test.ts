import { describe, it, expect } from "vitest";
import { combineLevelClause, experienceBucket, isContradictoryLevelExperience, isContradictoryLevelRoles, levelExceptionClause, levelExceptionTerms, levelOrClauseWithRoleExceptions } from "@/lib/jobs/contradictoryFilters";

describe("experienceBucket (same branch order as the search route)", () => {
  it.each([["3-5", "mid"], ["Mid", "mid"], ["1-3", "entry"], ["junior", "entry"], ["8+", "lead"], ["5-8", "lead"], ["senior", "senior"], ["all", null], ["", null], [undefined, null]])("%s", (v, want) => {
    expect(experienceBucket(v as string | undefined)).toBe(want);
  });
});
describe("isContradictoryLevelExperience", () => {
  it("level=senior with experience 3-5 can never match", () => { expect(isContradictoryLevelExperience("senior", "3-5")).toBe(true); });
  it("level lead / senior,lead with mid or entry experience", () => {
    expect(isContradictoryLevelExperience("lead", "mid")).toBe(true);
    expect(isContradictoryLevelExperience("senior,lead", "1-3")).toBe(true);
  });
  it("any compatible level keeps the normal query", () => {
    expect(isContradictoryLevelExperience("senior,mid", "3-5")).toBe(false);
    expect(isContradictoryLevelExperience("entry", "1-3")).toBe(false);
    expect(isContradictoryLevelExperience("mid", "3-5")).toBe(false);
    expect(isContradictoryLevelExperience("intern", "3-5")).toBe(false);
  });
  it("other experience buckets and no level or no experience are unchanged", () => {
    expect(isContradictoryLevelExperience("senior", "5-8")).toBe(false);
    expect(isContradictoryLevelExperience("senior", "senior")).toBe(false);
    expect(isContradictoryLevelExperience("entry", "8+")).toBe(false);
    expect(isContradictoryLevelExperience("", "3-5")).toBe(false);
    expect(isContradictoryLevelExperience("senior", "")).toBe(false);
    expect(isContradictoryLevelExperience("senior", "all")).toBe(false);
    expect(isContradictoryLevelExperience("nonsense", "3-5")).toBe(false);
  });
});

describe("isContradictoryLevelRoles: a saved title that names an excluded level", () => {
  it("is contradictory for a senior saved role with an entry or intern level", () => {
    // The defect: the page asks for this job (a saved role chip) and the level clause then removes it.
    expect(isContradictoryLevelRoles("entry", ["Senior Software Engineer"])).toBe(true);
    expect(isContradictoryLevelRoles("intern", ["Senior Software Engineer"])).toBe(true);
    expect(isContradictoryLevelRoles("entry,intern", ["Sr. Backend Engineer"])).toBe(true);
    expect(isContradictoryLevelRoles("entry", ["Staff Engineer"])).toBe(true);
    expect(isContradictoryLevelRoles("entry", ["Engineering Director"])).toBe(true);
  });

  it("is not contradictory when the level keeps senior titles", () => {
    // Mid keeps senior and sr. since 12 Dec, and senior/lead/director obviously do.
    expect(isContradictoryLevelRoles("mid", ["Senior Software Engineer"])).toBe(false);
    expect(isContradictoryLevelRoles("senior", ["Senior Software Engineer"])).toBe(false);
    expect(isContradictoryLevelRoles("lead", ["Senior Software Engineer"])).toBe(false);
    expect(isContradictoryLevelRoles("", ["Senior Software Engineer"])).toBe(false);
    expect(isContradictoryLevelRoles("all", ["Senior Software Engineer"])).toBe(false);
  });

  it("is not contradictory for saved roles that name no level", () => {
    expect(isContradictoryLevelRoles("entry", ["Software Engineer"])).toBe(false);
    expect(isContradictoryLevelRoles("entry", ["Product Manager", "Data Analyst"])).toBe(false);
    expect(isContradictoryLevelRoles("entry", [])).toBe(false);
    expect(isContradictoryLevelRoles("entry", null)).toBe(false);
    expect(isContradictoryLevelRoles("entry", ["   "])).toBe(false);
  });

  it("one level-naming saved role is enough, mixed lists included", () => {
    // The user saved the senior title themselves; the coarse bucket must not delete it.
    expect(isContradictoryLevelRoles("entry", ["Software Engineer", "Senior Software Engineer"])).toBe(true);
  });
});

describe("the saved-role exception clause", () => {
  it("admits the saved role inside the level clause instead of dropping the level filter", () => {
    const base = "and(job_type.neq.internship,title.not.ilike.%senior%)";
    const clause = levelOrClauseWithRoleExceptions("entry", ["Senior Software Engineer"], base);
    // The level's own conditions survive, and the saved title is OR-ed in beside them.
    expect(clause).toBe(`${base},title.ilike.%senior software engineer%`);
  });

  it("leaves the level clause alone when nothing contradicts it", () => {
    const base = "and(job_type.neq.internship)";
    expect(levelOrClauseWithRoleExceptions("mid", ["Senior Software Engineer"], base)).toBe(base);
    expect(levelOrClauseWithRoleExceptions("entry", ["Product Manager"], base)).toBe(base);
    expect(levelOrClauseWithRoleExceptions("", ["Senior Software Engineer"], base)).toBe(base);
    expect(levelExceptionTerms("mid", ["Senior Software Engineer"])).toEqual([]);
  });

  it("one term per saved role, de-duplicated, and never able to restructure the filter", () => {
    expect(levelExceptionTerms("entry", ["Senior Software Engineer", "senior software engineer"])).toEqual([
      "senior software engineer",
    ]);
    // A saved role is user text: every character that could change the PostgREST structure is stripped.
    const [term] = levelExceptionTerms("entry", ["Senior %_(),Engineer*"]);
    expect(term).not.toMatch(/[%_(),*]/);
    expect(term).toContain("senior");
    expect(term).toContain("engineer");
  });

  it("still produces a clause when the level clause itself is null", () => {
    expect(levelOrClauseWithRoleExceptions("entry", ["Senior Software Engineer"], null)).toBe(
      "title.ilike.%senior software engineer%"
    );
  });
});

describe("the exception clause as its own arm (levelExceptionClause / combineLevelClause)", () => {
  it("renders terms as one OR-list, and nothing at all for no terms", () => {
    expect(levelExceptionClause(["senior software developer"])).toBe("title.ilike.%senior software developer%");
    expect(levelExceptionClause(["a role", "another role"])).toBe("title.ilike.%a role%,title.ilike.%another role%");
    expect(levelExceptionClause([])).toBeNull();
    expect(levelExceptionClause(null)).toBeNull();
  });

  it("joins to the level clause exactly as levelOrClauseWithRoleExceptions always has", () => {
    const base = "and(job_type.neq.internship)";
    const terms = levelExceptionTerms("entry", ["Senior Software Developer"]);
    expect(combineLevelClause(base, levelExceptionClause(terms))).toBe(
      levelOrClauseWithRoleExceptions("entry", ["Senior Software Developer"], base)
    );
    // No exception leaves the base clause untouched, and no base leaves the exception standing alone.
    expect(combineLevelClause(base, null)).toBe(base);
    expect(combineLevelClause(null, "title.ilike.%x%")).toBe("title.ilike.%x%");
  });

  it("reads terms that were already sanitised, so a hoisted intent can be handed back in", () => {
    const terms = levelExceptionTerms("entry", ["Senior Software Developer"]);
    expect(levelExceptionTerms("entry", terms)).toEqual(terms);
    // A tier that drops the level has no exception to apply, whatever the intent carries.
    expect(levelExceptionTerms("", terms)).toEqual([]);
  });
});
