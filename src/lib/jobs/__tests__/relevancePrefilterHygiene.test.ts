import { describe, expect, it } from "vitest";
import { buildRelevancePrefilter } from "@/lib/jobs/recommendations";

// Owner 10 Dec: the SQL prefilter OR'd up to 59 leading-wildcard branches on a real resume, including resume
// headings and degrees the parser handed back as roles. On the live corpus (610,021 active jobs) "Summary"
// matched 0 rows and "B.Tech" 398, and the same OR cost 8,271ms with those three branches against 294ms
// without them. A heading or a degree is not a job title.
describe("relevance prefilter drops resume headings and degrees", () => {
  const junk = {
    roles: ["Data Analyst"],
    categories: [],
    resumeProfile: {
      jobTitles: ["Summary", "B.Tech Computer Science"],
      preferredRoles: [],
      skills: ["Python", "SQL", "Excel", "Tableau", "Pandas", "Summary", "B.Tech"],
    },
  };
  const cleanTwin = {
    roles: ["Data Analyst"],
    categories: [],
    resumeProfile: {
      jobTitles: [],
      preferredRoles: [],
      skills: ["Python", "SQL", "Excel", "Tableau", "Pandas"],
    },
  };

  it("produces exactly the terms the same profile produces without the junk", () => {
    const withJunk = buildRelevancePrefilter(junk as any);
    const clean = buildRelevancePrefilter(cleanTwin as any);
    expect(withJunk).not.toBeNull();
    expect(withJunk!.terms).toEqual(clean!.terms);
    expect(withJunk!.orClause).toBe(clean!.orClause);
  });

  it("sends no heading, no degree and no word of a degree line", () => {
    const terms = buildRelevancePrefilter(junk as any)!.terms;
    for (const bad of ["summary", "b.tech", "b tech", "b tech computer science", "btech", "tech", "computer"]) {
      expect(terms, bad).not.toContain(bad);
    }
  });

  it("keeps the real role terms", () => {
    const terms = buildRelevancePrefilter(junk as any)!.terms;
    expect(terms).toContain("data analyst");
    expect(terms).toContain("python");
  });

  it("a degree written with a space is caught too", () => {
    const p = buildRelevancePrefilter({
      roles: ["Software Engineer"],
      categories: [],
      resumeProfile: { jobTitles: ["B Tech Computer Science"], preferredRoles: [], skills: ["Java"] },
    } as any);
    expect(p!.terms).not.toContain("b tech computer science");
    expect(p!.terms).not.toContain("computer");
    expect(p!.terms).toContain("software engineer");
  });
});
