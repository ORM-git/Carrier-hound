import { describe, expect, it } from "vitest";
import { buildRelevancePrefilter } from "@/lib/jobs/recommendations";
import { collapseSubsumedTerms } from "@/lib/jobs/termSubsumption";

// Owner, 10 Dec: the relevance prefilter generated 71 `title.ilike.%term%` branches for a live full-stack
// profile, and 41 of them could not match a row the OR did not already match (%engineer% alone covers
// platform / infrastructure / cloud / mobile / qa / test / automation / security / application / devops /
// data / ml / ai engineer, engineering manager, forward deployed engineer). Substring-superset reasoning
// says the collapse is free. This file executes it: the 71-branch clause and the shipped clause are
// evaluated over a fixture corpus and must select the same rows.

const FULLSTACK = {
  roles: ["Full Stack Developer", "Data Engineer", "Senior Software Engineer"],
  categories: [],
  resumeProfile: {
    jobTitles: [],
    preferredRoles: [],
    skills: ["JavaScript", "TypeScript", "Python"],
  },
} as any;

const DESIGNER = {
  roles: ["Product Designer"],
  categories: [],
  resumeProfile: { jobTitles: [], preferredRoles: [], skills: ["Figma", "Sketch"] },
} as any;

const HR = { roles: ["HR Manager", "Health Systems Analyst", "Account Executive"], categories: [] } as any;

/** Split a PostgREST or() body on the commas that separate branches, not on the ones inside `category.in.(a,b)`. */
function parseOrClause(orClause: string): { titleTerms: string[]; categories: string[] } {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of orClause) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  if (current) parts.push(current);
  const titleTerms: string[] = [];
  const categories: string[] = [];
  for (const part of parts) {
    const title = /^title\.ilike\.%(.*)%$/.exec(part);
    if (title) titleTerms.push(title[1]);
    const cat = /^category\.in\.\((.*)\)$/.exec(part);
    if (cat) categories.push(...cat[1].split(","));
  }
  return { titleTerms, categories };
}

/** The clause as Postgres evaluates it: a row matches when any title branch is a substring of the title, or its category is listed. */
function selects(clause: { titleTerms: string[]; categories: string[] }, row: { title: string; category: string }): boolean {
  const title = (row.title || "").toLowerCase();
  if (title && clause.titleTerms.some((t) => title.includes(t.toLowerCase()))) return true;
  return clause.categories.includes((row.category || "").toLowerCase().trim());
}

/**
 * One row per substring relationship in the clause, plus the cases a naive "drop anything long" would break:
 * a row that only the full term's words match, near-misses that are one character short of a branch, a row
 * that matches neither, an empty title, and rows that match only through the category branch.
 */
function fixturesFor(clause: { titleTerms: string[]; categories: string[] }) {
  const rows: { title: string; category: string }[] = [];
  for (const term of clause.titleTerms) {
    rows.push({ title: `Senior ${term}`, category: "other" });
    rows.push({ title: `${term} - Remote`, category: "other" });
    rows.push({ title: `${term.slice(0, Math.max(1, term.length - 1))}`, category: "other" }); // one char short
  }
  rows.push({ title: "Warehouse Associate", category: "other" });
  rows.push({ title: "", category: "other" });
  rows.push({ title: "Operations Coordinator", category: "other" });
  for (const category of clause.categories) rows.push({ title: "Untitled Role", category });
  return rows;
}

describe("subsumed prefilter branches are collapsed without changing a single match", () => {
  it("evaluates the uncollapsed 71-branch clause and the shipped clause to the same rows", () => {
    const p = buildRelevancePrefilter(FULLSTACK)!;
    const shipped = parseOrClause(p.orClause);
    // `terms` is the full relevant set; the clause is the collapsed form of it.
    const before = { titleTerms: p.terms, categories: p.categories };
    expect(before.titleTerms).toHaveLength(71);
    expect(shipped.titleTerms).toHaveLength(30);

    const fixtures = fixturesFor(before);
    const beforeRows = fixtures.filter((row) => selects(before, row));
    const afterRows = fixtures.filter((row) => selects(shipped, row));
    expect(afterRows).toEqual(beforeRows);
    // The fixtures are not vacuous: the clause selects a real subset, not everything and not nothing.
    expect(beforeRows.length).toBeGreaterThan(20);
    expect(beforeRows.length).toBeLessThan(fixtures.length);
  });

  it("the shipped clause is exactly the collapsed form of the terms, in order", () => {
    for (const profile of [FULLSTACK, DESIGNER, HR]) {
      const p = buildRelevancePrefilter(profile)!;
      const collapsed = collapseSubsumedTerms(p.terms);
      expect(parseOrClause(p.orClause).titleTerms).toEqual(collapsed.kept);
      expect(parseOrClause(p.orClause).categories).toEqual(p.categories);
    }
  });

  it("holds for every profile shape, not just the full-stack one", () => {
    for (const profile of [FULLSTACK, DESIGNER, HR]) {
      const p = buildRelevancePrefilter(profile)!;
      const shipped = parseOrClause(p.orClause);
      const before = { titleTerms: p.terms, categories: p.categories };
      const fixtures = fixturesFor(before);
      expect(fixtures.filter((row) => selects(before, row)), JSON.stringify(profile)).toEqual(
        fixtures.filter((row) => selects(shipped, row))
      );
    }
  });

  it("every dropped branch is covered by a kept one that is its own substring", () => {
    for (const profile of [FULLSTACK, DESIGNER, HR]) {
      const p = buildRelevancePrefilter(profile)!;
      const collapsed = collapseSubsumedTerms(p.terms);
      for (const { term, by } of collapsed.subsumed) {
        expect(collapsed.kept, `${term} <- ${by}`).toContain(by);
        expect(term.includes(by), `${term} does not contain ${by}`).toBe(true);
        expect(by.length).toBeLessThan(term.length);
      }
      // And nothing kept is still covered by another kept branch: the collapse is complete, not partial.
      for (const term of collapsed.kept) {
        expect(collapsed.kept.filter((o) => o !== term && o.length < term.length && term.includes(o)), term).toEqual([]);
      }
    }
  });

  it("pins the live full-stack reduction: 71 branches in, 30 out, and which 41 went", () => {
    const p = buildRelevancePrefilter(FULLSTACK)!;
    expect(p.terms).toEqual([
      "software", "developer", "backend", "back-end", "back end", "frontend",
      "front-end", "front end", "full stack", "full-stack", "fullstack", "programmer",
      "sde", "swe", "devops", "sre", "site reliability", "platform engineer",
      "infrastructure engineer", "cloud engineer", "mobile engineer", "ios", "android", "qa engineer",
      "sdet", "test engineer", "automation engineer", "web developer", "firmware", "embedded",
      "security engineer", "application engineer", "software architect", "engineering manager", "member of technical staff", "software engineer",
      "software developer", "software development engineer", "backend engineer", "back-end engineer", "frontend engineer", "front-end engineer",
      "full stack engineer", "full-stack engineer", "fullstack engineer", "forward deployed engineer", "devops engineer", "site reliability engineer",
      "growth engineer", "data scientist", "data analyst", "data engineer", "analytics", "business intelligence",
      "bi analyst", "bi developer", "machine learning", "ml engineer", "ai engineer", "data science",
      "statistician", "engineer", "engineering", "technical", "full stack developer", "stack",
      "data", "senior software engineer", "javascript", "typescript", "python",
    ]);
    const collapsed = collapseSubsumedTerms(p.terms);
    expect(collapsed.kept).toEqual([
      "software", "developer", "backend", "back-end", "back end", "frontend", "front-end", "front end",
      "programmer", "sde", "swe", "devops", "sre", "site reliability", "ios", "android", "firmware",
      "embedded", "analytics", "business intelligence", "bi analyst", "machine learning", "statistician",
      "engineer", "technical", "stack", "data", "javascript", "typescript", "python",
    ]);
    expect(collapsed.subsumed.map((s) => s.term).sort()).toEqual([
      "ai engineer", "application engineer", "automation engineer", "back-end engineer", "backend engineer",
      "bi developer", "cloud engineer", "data analyst", "data engineer", "data science", "data scientist",
      "devops engineer", "engineering", "engineering manager", "forward deployed engineer",
      "front-end engineer", "frontend engineer", "full stack", "full stack developer", "full stack engineer",
      "full-stack", "full-stack engineer", "fullstack", "fullstack engineer", "growth engineer",
      "infrastructure engineer", "member of technical staff", "ml engineer", "mobile engineer",
      "platform engineer", "qa engineer", "sdet", "security engineer", "senior software engineer",
      "site reliability engineer", "software architect", "software developer", "software development engineer",
      "software engineer", "test engineer", "web developer",
    ]);
    // The clause really is the smaller one: 41 fewer leading-wildcard branches for the planner.
    expect(p.orClause).not.toContain("title.ilike.%software engineer%");
    expect(p.orClause).toContain("title.ilike.%engineer%");
  });
});

describe("collapseSubsumedTerms", () => {
  it("keeps the shortest covering term and the original order", () => {
    expect(collapseSubsumedTerms(["engineer", "data engineer", "designer", "product designer"])).toEqual({
      kept: ["engineer", "designer"],
      subsumed: [
        { term: "data engineer", by: "engineer" },
        { term: "product designer", by: "designer" },
      ],
    });
  });

  it("reports the most general subsumer when there are several", () => {
    expect(collapseSubsumedTerms(["data", "data engineer", "senior data engineer"])).toEqual({
      kept: ["data"],
      subsumed: [
        { term: "data engineer", by: "data" },
        { term: "senior data engineer", by: "data" },
      ],
    });
  });

  it("drops nothing when no term contains another", () => {
    const terms = ["designer", "ux", "figma"];
    expect(collapseSubsumedTerms(terms)).toEqual({ kept: terms, subsumed: [] });
  });

  it("is idempotent", () => {
    const once = collapseSubsumedTerms(["engineer", "data engineer", "software engineer", "data"]);
    expect(collapseSubsumedTerms(once.kept).subsumed).toEqual([]);
  });

  it("drops a branch only when a kept branch is really inside it", () => {
    // "engineering" contains "engineer" (dropped). "devops" contains neither and must survive.
    expect(collapseSubsumedTerms(["engineer", "engineering", "devops"])).toEqual({
      kept: ["engineer", "devops"],
      subsumed: [{ term: "engineering", by: "engineer" }],
    });
    // A partial word still counts: `%enginee%` is a superset of `%engineer%`, exactly as ILIKE reads it.
    expect(collapseSubsumedTerms(["enginee", "engineer"])).toEqual({
      kept: ["enginee"],
      subsumed: [{ term: "engineer", by: "enginee" }],
    });
  });
});
