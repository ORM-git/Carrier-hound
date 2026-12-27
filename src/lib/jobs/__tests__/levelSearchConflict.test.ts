import { describe, expect, it } from "vitest";
import { isContradictoryLevelSearch } from "@/lib/jobs/contradictoryFilters";

/**
 * "Senior Software Engineer" with level=entry returned 25 associate and junior engineers on the live route: the ask
 * was silently rewritten into the half the level clause could satisfy. A term naming a level the clause excludes has
 * no row that satisfies both, so the route answers empty and names the conflict.
 *
 * The pair matters: a detector that caught every search would empty the feed for anyone who typed a common word, and
 * mid plus a senior term is a legitimate ask since the mid level keeps senior titles.
 */
describe("a search term naming a level the facet excludes", () => {
  it.each(["Senior Software Engineer", "Sr. Backend Engineer", "Staff Engineer", "Principal Architect", "Lead Data Scientist"])(
    "is a conflict at entry level: %s",
    (term) => {
      expect(isContradictoryLevelSearch("entry", term)).toBe(true);
      expect(isContradictoryLevelSearch("intern", term)).toBe(true);
      expect(isContradictoryLevelSearch("junior", term)).toBe(true);
    }
  );

  it("is not a conflict at mid, where senior titles are kept on purpose", () => {
    expect(isContradictoryLevelSearch("mid", "Senior Software Engineer")).toBe(false);
  });

  it("is not a conflict at senior or lead", () => {
    expect(isContradictoryLevelSearch("senior", "Senior Software Engineer")).toBe(false);
    expect(isContradictoryLevelSearch("lead", "Staff Engineer")).toBe(false);
  });

  it("leaves an ordinary term alone at entry level", () => {
    expect(isContradictoryLevelSearch("entry", "Software Engineer")).toBe(false);
    expect(isContradictoryLevelSearch("entry", "Data Analyst")).toBe(false);
    expect(isContradictoryLevelSearch("entry", "")).toBe(false);
  });

  it("leaves a search alone when no level is selected", () => {
    expect(isContradictoryLevelSearch("", "Senior Software Engineer")).toBe(false);
    expect(isContradictoryLevelSearch("all", "Senior Software Engineer")).toBe(false);
  });

  it("does not read a word that merely contains a level word", () => {
    expect(isContradictoryLevelSearch("entry", "Leadership Program Associate")).toBe(false);
  });
});
