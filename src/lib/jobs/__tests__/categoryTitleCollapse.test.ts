/**
 * The category chip's title terms, folded the same way the function hints are (22 Dec 2026).
 *
 * `categoryFilterOrClause` emitted one branch per term, and when a chip has a refusal it emitted `and(term, ¬refusal)`
 * per term - so a chip with 21 terms evaluated 21 regexes and the same refusal 21 times per row. The nested form
 * distributes: (t1∧¬R) ∨ (t2∧¬R) = (t1∨t2) ∧ ¬R. This folds it to one alternation with the refusal hoisted out, and the
 * gate is the same replay matrix the function hints use: same rows, through the same matcher the route's tests use.
 */
import { describe, expect, it } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import {
  categoryFilterOrClause,
  categoryFilterSpec,
  categoryFilterNotClause,
  matchesCategorySpec,
  TERM_LIST_CATEGORY_SLUGS,
} from "@/lib/jobs/categoryTitleFallback";
import { collapseTitleBranches } from "@/lib/jobs/titleClauseCollapse";
import { titleAlternatives } from "@/lib/jobs/__tests__/titleAlternatives";

const SLUGS = [...TERM_LIST_CATEGORY_SLUGS, "cyber-security", "mobile-dev", "logistics", "engineering", "security"];

const TITLES = [
  "Security Engineer", "Information Security Analyst", "Penetration Tester", "SOC Analyst", "Cybersecurity Lead",
  "Mobile Developer", "iOS Engineer", "Android Developer", "Flutter Developer", "React Native Engineer",
  "Warehouse Associate", "Forklift Operator", "Truck Driver", "CDL Driver", "Inventory Controller",
  "Logistics Engineer", "Supply Chain Manager", "Freight Forwarder", "Sales Manager Freight Forwarding",
  "Warehouse Installer", "Sr. Inventory Accountant", "Software Engineer", "Marketing Manager", "Registered Nurse",
  "Teacher", "Hotel Manager", "Retail Cashier", "Construction Electrician", "Data Analyst", "Product Manager",
];

/** The pre-collapse shape: every folded alternation expanded back, and the refusal nested per term. */
function expand(clause: string, refusal: string | null): string {
  const out: string[] = [];
  for (const branch of clause.split(",")) {
    const hoisted = /^and\((.*),title\.not\.imatch\.(.*)\)$/.exec(branch);
    if (hoisted) {
      const [, termsExpr, refuse] = hoisted;
      const words = /^title\.imatch\.\\y\((.*)\)\\y$/.exec(termsExpr);
      const alts = words ? words[1].split("|") : [termsExpr.replace(/^title\.imatch\.\\y|\\y$/g, "")];
      for (const alt of alts) out.push(`and(title.imatch.\\y${alt}\\y,title.not.imatch.${refuse})`);
      continue;
    }
    const words = /^title\.imatch\.\\y\((.*)\)\\y$/.exec(branch);
    if (words) {
      for (const alt of words[1].split("|")) out.push(`title.imatch.\\y${alt}\\y`);
      continue;
    }
    out.push(branch);
  }
  return out.join(",");
}

describe("the category chip's title terms", () => {
  it("accepts exactly the rows the per-term form accepted, for every chip with terms", () => {
    let compared = 0;
    let withRefusal = 0;
    for (const slug of SLUGS) {
      const spec = categoryFilterSpec(slug);
      if (!spec || spec.terms.length === 0) continue;
      const clause = categoryFilterOrClause(spec);
      const legacy = expand(clause, categoryFilterNotClause(spec));
      if (categoryFilterNotClause(spec)) withRefusal += 1;
      for (const title of TITLES) {
        for (const category of ["engineering", "logistics", "security", "other"]) {
          const row = { title, category };
          expect(matchesPostgrestOr(clause, row), `${slug} / "${title}" / ${category}\ncollapsed: ${clause}\nlegacy: ${legacy}`)
            .toBe(matchesPostgrestOr(legacy, row));
          // The client twin, which reads the same spec, must agree with the server's clause.
          expect(matchesCategorySpec(row, spec), `${slug} / "${title}" twin`).toBe(matchesPostgrestOr(clause, row));
          compared += 1;
        }
      }
    }
    expect(compared, "the matrix actually ran").toBeGreaterThan(400);
    // No chip in the tables carries terms AND a refusal at once while the category fallback is off (its terms come from
    // that flag), so the hoist is exercised by the synthetic cell below rather than counted here.
    expect(withRefusal).toBeGreaterThanOrEqual(0);
  });

  it("hoists the refusal out of the terms, and the hoisted form accepts exactly what the nested form did", () => {
    // The one shape the current tables do not produce: a chip with both terms and a refusal. The nested form is
    // (t1 ∧ ¬R) ∨ (t2 ∧ ¬R); the hoisted form is (t1 ∨ t2) ∧ ¬R, which is the same set by distributivity.
    const spec = { categories: ["logistics"], terms: ["warehouse", "supply chain", "freight"], exclude: ["engineer", "sales"], allow: [] };
    const clause = categoryFilterOrClause(spec);
    expect(clause).toContain("and(title.imatch.\\y(warehouse|supply chain|freight)\\y,title.not.imatch.");
    const legacy = expand(clause, categoryFilterNotClause(spec));
    for (const title of ["Warehouse Manager", "Sales Manager Freight Forwarding", "Warehouse Engineer", "Supply Chain Lead", "Freight Sales", "Software Engineer"]) {
      const row = { title, category: "logistics" };
      expect(matchesPostgrestOr(clause, row), `${title}\n${clause}\n${legacy}`).toBe(matchesPostgrestOr(legacy, row));
      expect(matchesCategorySpec(row, spec as any)).toBe(matchesPostgrestOr(clause, row));
    }
  });

  it("folds a chip's terms into one title branch", () => {
    const spec = categoryFilterSpec("cyber-security")!;
    const clause = categoryFilterOrClause(spec);
    const titleBranches = clause.split(",").filter((b) => b.includes("title."));
    expect(titleBranches.length, clause).toBe(1);
  });

  it("still refuses a quote and a comma inside a hint, and loses no real hint", () => {
    // The relaxation that lets an alternation carry parentheses is bounded here: a value that would break the or()
    // grammar never reaches the wire.
    expect(collapseTitleBranches([`title.imatch.\\ybad"hint\\y`, `title.imatch.\\ybad,hint\\y`])).toEqual([]);
    expect(collapseTitleBranches([`title.imatch.\\yok\\y`, `title.imatch.\\ybad"hint\\y`])).toEqual(["title.imatch.\\yok\\y"]);
    // And no chip in the tables loses a term to that guard: every term is still one of the alternatives the clause
    // matches a title against. Read from the positive title branches, so a term that had leaked into the refusal would
    // not count as kept.
    for (const slug of SLUGS) {
      const spec = categoryFilterSpec(slug);
      if (!spec || spec.terms.length === 0) continue;
      const clause = categoryFilterOrClause(spec);
      for (const term of spec.terms) {
        expect(titleAlternatives(clause), `${slug} lost "${term}"\n${clause}`).toContain(term);
      }
    }
  });
});
