/**
 * The collapse has to be invisible: same rows, fewer branches (22 Dec 2026).
 *
 * The builders emit one branch per title hint, and the SQL lane measured two statements carrying dozens of them at
 * 1.36s and 1.95s with 8,500-61,000 buffers. `collapseTitleBranches` folds them into at most two predicates. The gate is
 * this matrix: for every function the filter knows, the collapsed clause must accept exactly the titles the expanded
 * (one-branch-per-hint) form accepts, through the same PostgREST matcher the route's tests use.
 */
import { describe, expect, it } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { collapseTitleBranches } from "@/lib/jobs/titleClauseCollapse";
import { jobFunctionOrExpression, jobMatchesFunction, EXTRA_FUNCTION_SLUGS } from "@/lib/jobs/jobFunctionFilter";

/** The pre-collapse shape: every alternation expanded back into one branch per hint. */
function expand(clause: string): string {
  const out: string[] = [];
  for (const branch of clause.split(",")) {
    const substring = /^title\.imatch\.\((.*)\)$/.exec(branch);
    if (substring) {
      for (const alt of substring[1].split("|")) out.push(`title.ilike.%${alt.replace(/\\/g, "")}%`);
      continue;
    }
    const word = /^title\.imatch\.\\y\((.*)\)\\y$/.exec(branch);
    if (word) {
      for (const alt of word[1].split("|")) out.push(`title.imatch.\\y${alt.replace(/\\/g, "")}\\y`);
      continue;
    }
    out.push(branch);
  }
  return out.join(",");
}

const TITLES = [
  "Senior Software Engineer", "Software Developer", "Programmer Analyst", "Site Reliability Engineer", "SRE II",
  "DevOps Engineer", "Machine Learning Engineer", "LLM Platform Engineer", "AI Researcher", "Data Scientist",
  "Data Engineer", "Data Analyst", "Product Manager", "Product Owner", "UX Designer", "UI Designer",
  "Marketing Manager", "SEO Specialist", "Sales Manager", "Account Executive", "Business Development Rep",
  "Staff Accountant", "Finance Analyst", "Recruiter", "Talent Acquisition Partner", "HR Generalist",
  "Operations Manager", "QA Engineer", "SDET", "Customer Support Specialist", "Legal Counsel", "Compliance Officer",
  "Clinical Nurse", "Technical Writer", "Copywriter", "Consultant", "Strategy Analyst", "Electrical Engineer",
  "RF Engineer", "Firmware Engineer", "ASIC Designer", "Executive Assistant", "Chief of Staff", "Customer Success Manager",
  "Security Engineer", "Penetration Tester", "Android Developer", "iOS Engineer", "Flutter Developer",
  "Software Engineer, Security", "Software Development Manager", "Engineering Manager", "Salesforce Administrator",
  "Warehouse Associate", "Truck Driver", "Registered Nurse", "Talent Operations Coordinator", "Marketing Analyst",
];

const TOKENS = [
  "software-engineering", "ai-data-science", "architecture-security", "tech", "cyber-security", "mobile-dev",
  "consulting", "strategy-management", "electrical-engineering", "hardware-embedded", "executive-admin", "client-success",
  "software-engineering,ai-data-science,architecture-security,tech",
  "consulting,strategy-management,electrical-engineering,hardware-embedded,executive-admin,client-success",
  ...EXTRA_FUNCTION_SLUGS,
];

describe("collapseTitleBranches", () => {
  it("accepts exactly the titles the expanded form accepts, for every function the filter knows", () => {
    let compared = 0;
    for (const token of TOKENS) {
      const clause = jobFunctionOrExpression(token);
      if (!clause) continue;
      const legacy = expand(clause);
      for (const title of TITLES) {
        const row = { title, category: "engineering" };
        const collapsed = matchesPostgrestOr(clause, row);
        const expanded = matchesPostgrestOr(legacy, row);
        expect(collapsed, `${token} / "${title}"\ncollapsed: ${clause}\nexpanded: ${legacy}`).toBe(expanded);
        // And the client twin, which reads the same clause string, agrees with the server's answer.
        expect(jobMatchesFunction(row, token), `${token} / "${title}" twin`).toBe(collapsed);
        compared += 1;
      }
    }
    expect(compared, "the matrix actually ran").toBeGreaterThan(200);
  });

  it("folds a many-hint request into at most two title predicates", () => {
    const clause = jobFunctionOrExpression("software-engineering,ai-data-science,architecture-security,tech") ?? "";
    const titleBranches = clause.split(",").filter((b) => b.startsWith("title."));
    expect(titleBranches.length, clause).toBeLessThanOrEqual(2);
  });

  it("leaves a single hint exactly as it was, and refuses to fold a wildcard", () => {
    expect(collapseTitleBranches(["title.ilike.%software%"])).toEqual(["title.ilike.%software%"]);
    expect(collapseTitleBranches(["title.imatch.\\yios\\y"])).toEqual(["title.imatch.\\yios\\y"]);
    // A `%` or `_` is a wildcard in a LIKE and a literal in a regex, so folding it would change what it matches.
    expect(collapseTitleBranches(["title.ilike.%a_b%"])).toEqual(["title.ilike.%a_b%"]);
    expect(collapseTitleBranches([])).toEqual([]);
  });

  it("escapes regex metacharacters in a hint", () => {
    const [folded] = collapseTitleBranches(["title.ilike.%c++%", "title.ilike.%node.js%"]);
    expect(folded).toBe("title.imatch.(c\\+\\+|node\\.js)");
  });
});
