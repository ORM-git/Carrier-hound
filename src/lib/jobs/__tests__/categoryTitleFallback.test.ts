import { categoryFilterSpec, categoryFilterOrClause, matchesCategorySpec } from "../categoryTitleFallback";
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { applyCategoryFallback, categoryFallbackOrClause, CATEGORY_TITLE_FALLBACK_TERMS, TERM_LIST_CATEGORY_SLUGS } from "@/lib/jobs/categoryTitleFallback";

const rec = () => {
  const calls: Array<[string, ...unknown[]]> = [];
  const q: any = { or: (c: string) => (calls.push(["or", c]), q), eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), q) };
  return { q, calls };
};

// Mirrors PostgREST imatch with \y word boundaries (POSIX regex, case-insensitive).
const wholeWord = (title: string, term: string) => new RegExp(`\\b${term}\\b`, "i").test(title);

describe("category title fallback", () => {
  it("is whole-word: no substring match like Preconstruction", () => {
    expect(wholeWord("Preconstruction Manager", "construction")).toBe(false);
    expect(wholeWord("Construction Foreman", "construction")).toBe(true);
    expect(wholeWord("Hotel Front Desk", "hotel")).toBe(true);
    expect(wholeWord("Hoteliers Association Lead", "hotel")).toBe(false);
  });
  it("clause keeps category.eq first and uses imatch with \\y boundaries, no ilike", () => {
    const c = categoryFallbackOrClause("construction-trades", true)!;
    expect(c.startsWith("category.eq.construction-trades,")).toBe(true);
    expect(c).toContain("title.imatch.\\yconstruction\\y");
    expect(c).toContain("title.imatch.\\yelectrician\\y");
    expect(c).not.toContain("ilike");
    expect(categoryFallbackOrClause("logistics", true)).toContain("title.imatch.\\ysupply chain\\y");
  });
  it("covers the five bridged categories, the six live chips, and the group slugs a chip expands into", () => {
    expect(Object.keys(CATEGORY_TITLE_FALLBACK_TERMS).sort()).toEqual([
      "ai", "ai-ml", "analytics", "android", "appsec", "bi", "business-intelligence", "construction-trades",
      "content-marketing", "customer-support", "data", "data-analytics", "data-science", "design", "driving",
      "education", "finance", "flutter", "growth", "growth-marketing", "healthcare", "hospitality", "hr", "hr-talent",
      "infosec", "ios", "legal", "logistics", "marketing", "mobile", "mobile-dev", "operations", "people", "product",
      "product-marketing", "react-native", "recruiting", "retail", "sales", "security", "seo", "supply-chain",
      "talent", "transportation", "warehouse",
    ]);
    expect(categoryFallbackOrClause("engineering", true)).toBeNull();
  });

  // Owner, 11 Dec: these six fell through to `category.ilike.%slug%,title.ilike.%slug%`, a raw substring with no word
  // boundary, so "Christian" was an hr job and "production" a product job. Measured then: product 52.4% of its
  // matches wrong, hr 25.5%, design 5.3%, sales 5.1%, finance 5.0%, marketing 2.7%.
  it("the six chip slugs match on whole words only, never as a substring", () => {
    const cases: Array<[string, string, string[]]> = [
      ["hr", "Christian School Teacher", []],
      ["hr", "Warehouse Hourly Associate", []],
      ["hr", "Shrink Control Lead", []],
      ["product", "Production Operator", []],
      ["product", "Food Production Supervisor", []],
      ["design", "Designed Structures Engineer", []],
      ["sales", "Wholesale Assistant", []],
      ["finance", "Refinance Specialist", []],
      ["marketing", "Marketing", ["marketing"]],
    ];
    for (const [slug, title, expected] of cases) {
      const clause = categoryFallbackOrClause(slug, true)!;
      expect(clause, slug).toContain(`category.eq.${slug}`);
      const matched = CATEGORY_TITLE_FALLBACK_TERMS[slug].filter((t) => wholeWord(title, t));
      expect(matched, `${slug} / ${title}`).toEqual(expected);
    }
  });

  // QA, 11 Dec: the hr list was thinner than the real world - "recruitment" missing while "recruiting" was there, and
  // nothing for people ops, head of people, compensation, employee relations, learning and development or HRIS. Each
  // term is pinned by a title that only it can match, so removing one fails here rather than going quiet.
  it("the hr list reaches the common real hr titles", () => {
    const cases: Array<[string, string]> = [
      ["human resources", "Human Resources Manager"],
      ["recruitment", "Recruitment Coordinator"],
      ["recruiting", "Technical Recruiting Partner"],
      ["recruiter", "Senior Recruiter"],
      ["talent acquisition", "Talent Acquisition Specialist"],
      ["people ops", "People Ops Manager"],
      ["people operations", "People Operations Lead"],
      ["head of people", "Head of People"],
      ["compensation", "Compensation Analyst"],
      ["employee relations", "Employee Relations Advisor"],
      ["learning and development", "Learning and Development Manager"],
      ["hris", "HRIS Analyst"],
      ["payroll", "Payroll Specialist"],
      ["hrbp", "HRBP, EMEA"],
    ];
    for (const [term, title] of cases) {
      expect(CATEGORY_TITLE_FALLBACK_TERMS.hr, term).toContain(term);
      expect(wholeWord(title, term), `${term} / ${title}`).toBe(true);
    }
    // The list stays a list of terms, not a taxonomy: a title that is not hr still matches none of them.
    for (const title of ["Christian School Teacher", "Warehouse Hourly Associate", "Shrink Control Lead", "Marketing Manager"]) {
      expect(CATEGORY_TITLE_FALLBACK_TERMS.hr.filter((t) => wholeWord(title, t)), title).toEqual([]);
    }
  });

  it("every live chip slug resolves to an explicit clause instead of the accidental else", () => {
    for (const slug of ["marketing", "sales", "finance", "product", "design", "hr"]) {
      expect(TERM_LIST_CATEGORY_SLUGS.has(slug), slug).toBe(true);
      const clause = categoryFallbackOrClause(slug, true)!;
      // Exact category value first, then whole-word title terms: no `ilike`, no bare substring.
      expect(clause.startsWith(`category.eq.${slug},`), slug).toBe(true);
      expect(clause, slug).not.toContain("ilike");
      expect(clause, slug).toContain("title.imatch.");
    }
    // A slug nobody offers keeps the old behaviour, so this change is not a taxonomy rewrite.
    expect(TERM_LIST_CATEGORY_SLUGS.has("executive")).toBe(false);
  });
  it("fallback on: one or() with the clause", () => {
    const { q, calls } = rec();
    applyCategoryFallback(q, "retail", true);
    expect(calls).toEqual([["or", categoryFallbackOrClause("retail", true)]]);
  });
  it("fallback off (after the backfill): category eq only, no title match", () => {
    const { q, calls } = rec();
    applyCategoryFallback(q, "hospitality", false);
    expect(calls).toEqual([["eq", "category", "hospitality"]]);
  });

  // 12 Dec: the chains stopped carrying their own per-slug ladders. Each one now asks categoryFilterSpec for the
  // predicate, which is the same definition the catalog counts with - so a slug cannot be filtered one way and
  // counted another. This pins that shape: no chain may reintroduce a hand-written per-slug category clause.
  it("every filter chain builds its category clause from the one shared spec", () => {
    for (const f of [
      "src/app/api/jobs/recommended/route.ts",
      "src/app/api/jobs/search/route.ts",
      "src/lib/jobs/service.ts",
      "src/lib/jobs/searchFilters.ts",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("categoryFilterSpec(c)");
      expect(src, f).toContain("categoryFilterOrClause(categorySpec)");
      // No raw substring category match is added by these chains any more (the shared spec never emits an ilike).
      expect(src, f).not.toContain('title.ilike.%ops%');
      expect(src, f).not.toContain('title.ilike.%health%');
      expect(src, f).not.toContain('title.ilike.%support%,title.ilike.%customer%');
    }
    // No chain keeps a hand-written per-slug ladder any more.
    for (const f of ["src/app/api/jobs/search/route.ts", "src/app/api/jobs/recommended/route.ts", "src/lib/jobs/service.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toContain('if (c === "trending")');
      expect(src, f).not.toContain('c === "ai-machine-learning"');
    }
  });
});
  // Owner, 11 Dec: mobile-dev was the last live chip with no branch, so the recommended route built
  // `category.ilike.%mobile-dev%,title.ilike.%mobile-dev%` for it and the pool query timed out into a 503 while the
  // search path answered in 1.2s. It now matches its category value exactly plus platform phrases, and never a bare
  // "mobile" - "Mobile, AL" is a place, not a mobile job.
  it("mobile-dev matches its category and platform phrases, never a bare mobile", () => {
    const c = categoryFallbackOrClause("mobile-dev", true)!;
    expect(c.startsWith("category.eq.mobile-dev,")).toBe(true);
    expect(c).toContain("title.imatch.\\yios\\y");
    expect(c).toContain("title.imatch.\\yandroid\\y");
    expect(c).toContain("title.imatch.\\yreact native\\y");
    expect(c).not.toContain("ilike");
    expect(c).not.toMatch(/imatch\.\\ymobile\\y/);
    expect(TERM_LIST_CATEGORY_SLUGS.has("mobile-dev")).toBe(true);
  });

describe("the four chips that are not stored categories have specs too", () => {
  // They used to return null, so the relaxed tier had no predicate for them and admitted anything. "other" is about
  // 31 percent of the corpus, so the chip most likely to be picked was the one still carrying the original bug.
  it("other selects exactly the other bucket", () => {
    const spec = categoryFilterSpec("other")!;
    expect(spec).toEqual({ categories: ["other"], terms: [] });
    expect(categoryFilterOrClause(spec)).toBe("category.eq.other");
    expect(matchesCategorySpec({ category: "other" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Backend Engineer" }, spec)).toBe(false);
  });

  it("remote is the boolean, not a category list - an empty categories list must not become in('category', [])", () => {
    const spec = categoryFilterSpec("remote")!;
    expect(spec.categories).toEqual([]);
    expect(spec.remote).toBe(true);
    expect(categoryFilterOrClause(spec)).toContain("remote.eq.true");
    expect(matchesCategorySpec({ category: "design", remote: true }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "design", remote: false }, spec)).toBe(false);
  });

  it("internships and fresher carry job type and title terms", () => {
    const intern = categoryFilterSpec("internships")!;
    expect(intern.jobTypes).toEqual(["internship"]);
    expect(intern.terms).toContain("internship");
    expect(matchesCategorySpec({ job_type: "internship" }, intern)).toBe(true);
    const fresher = categoryFilterSpec("fresher")!;
    expect(fresher.terms).toContain("junior");
    expect(matchesCategorySpec({ title: "Junior Developer" }, fresher)).toBe(true);
  });
});

describe("the internships chip keeps the coverage the hand-written clause had", () => {
  // When two implementations are merged into one, the merged version has to be the union of what both did. The
  // hand-written clause matched %co-op% and %coop%; the first version of this spec did not, and co-op roles silently
  // left the chip.
  it("admits a co-op title that is not job_type internship", () => {
    const spec = categoryFilterSpec("internships")!;
    expect(matchesCategorySpec({ category: "engineering", title: "Co-op Software Engineer", job_type: "full-time" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Coop Software Engineer", job_type: "full-time" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Senior Backend Engineer", job_type: "full-time" }, spec)).toBe(false);
  });
});
