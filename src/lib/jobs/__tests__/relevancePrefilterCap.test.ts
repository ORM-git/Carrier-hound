import { describe, expect, it } from "vitest";
import { buildRelevancePrefilter } from "@/lib/jobs/recommendations";
import { normalizeUserCountries } from "@/lib/jobs/eligibility";
import { getCountryFilterClause } from "@/lib/countries";

// Owner P0 (6 Dec): a signed-in profile with 9 saved roles produced a 53-term OR prefilter; each pool
// query (plus the tier-continuation re-query) ran 10-20s+ and the client aborted the feed. The SQL
// prefilter is a superset for the in-JS gate, so capping its inputs keeps ranking intact.
describe("relevance prefilter caps (owner P0, 6 Dec)", () => {
  const nineRoles = [
    "HR Manager", "Health Systems Analyst", "Account Executive", "Sales Manager",
    "Business Development", "Customer Success Manager", "Operations Manager", "Project Manager", "Recruiter",
  ];

  it("capping at 3 roles bounds the OR however many roles the profile saves", () => {
    const p = buildRelevancePrefilter({ roles: nineRoles } as any);
    expect(p).not.toBeNull();
    expect(p!.orClause.length).toBeLessThanOrEqual(1521); // the 9-role regression size
    // The OR stays a superset of the JS gate: no term-level slicing (a 1-role profile legitimately
    // produces ~50 field/keyword terms; slicing them drops on-role jobs from the pool).
    expect(p!.terms.length).toBeGreaterThan(20);
  });

  it("keeps the top roles' terms and drops the tail roles", () => {
    const p = buildRelevancePrefilter({ roles: nineRoles } as any);
    expect(p!.terms).toContain("talent acquisition"); // HR Manager (role 1) field
    expect(p!.terms).toContain("account executive"); // role 3
    expect(p!.terms).not.toContain("operations"); // role 7 is past the cap
    expect(p!.terms).not.toContain("project"); // role 8 is past the cap
  });

  it("leaves small profiles untouched", () => {
    const one = buildRelevancePrefilter({ roles: ["Software Engineer"] } as any);
    expect(one).not.toBeNull();
    expect(one!.terms).toContain("engineer");
    expect(one!.terms).toContain("software");
  });
});

// #1454: the prefilter added every field keyword, role token and skill with no filtering, so a parser's section
// headings ("Summary", "Education") and degree lines ("B.Tech Computer Science") became leading-wildcard title terms
// and the pool became "the latest 1,000 jobs containing the word Summary". The rules that decide this already exist for
// the resume-driven feed (src/lib/jobs/roleTermRules.ts); this asserts the prefilter reads them instead of its own.
describe("a resume heading is not a search term (#1454)", () => {
  const withHeadings = {
    // The real role comes first on purpose: the prefilter caps saved roles at three, and this test is about what the
    // rules drop, not about the cap (the first describe here covers that).
    roles: ["Backend Developer", "Summary", "Education", "B.Tech Computer Science"],
    resumeProfile: {
      titles: ["Summary", "B.Tech Computer Science"],
      headline: "Education",
      skills: ["Summary", "Java"],
    },
  };

  it("drops headings, document labels and degree lines from the title terms", () => {
    const p = buildRelevancePrefilter(withHeadings as any)!;
    for (const junk of ["summary", "education", "b.tech computer science", "profile", "skills"]) {
      expect(p.terms, junk).not.toContain(junk);
    }
    // The real role and its skill survive: this is a filter, not a purge.
    expect(p.terms).toContain("backend developer");
    expect(p.terms).toContain("java");
  });

  it("keeps the OR a superset of the relevance gate for a profile of real roles", () => {
    // The rule must not narrow a normal profile: every real role still contributes terms.
    const p = buildRelevancePrefilter({ roles: ["Backend Developer", "Data Analyst"] } as any)!;
    expect(p.terms).toContain("backend developer");
    expect(p.terms).toContain("data analyst");
  });
});

// The UI has sent both "IN" and "India" (owner P0, 6 Dec). Both must resolve to the same clause.
describe("country filter accepts ISO codes and full names", () => {
  it("resolves a full country name to its ISO code", () => {
    expect(normalizeUserCountries(["India"]).codes).toEqual(["IN"]);
    expect(normalizeUserCountries(["IN"]).codes).toEqual(["IN"]);
  });

  it("produces one clause for either format", () => {
    const fromName = normalizeUserCountries(["India"]).codes.map((c) => getCountryFilterClause(c));
    const fromCode = normalizeUserCountries(["IN"]).codes.map((c) => getCountryFilterClause(c));
    expect(fromName).toEqual(fromCode);
    expect(fromCode[0]).toContain("country_code.eq.IN");
  });
});
