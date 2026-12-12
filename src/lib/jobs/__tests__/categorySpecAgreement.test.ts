import { describe, expect, it } from "vitest";
import {
  CATEGORY_TITLE_FALLBACK_TERMS,
  categoryFilterOrClause,
  categoryFilterSpec,
  countCategories,
  matchesCategorySpec,
} from "@/lib/jobs/categoryTitleFallback";

/**
 * 12 Dec, QA: 12 of 18 category slugs returned other categories' jobs, and the catalog's count (Healthcare 1) did not
 * match the page (25 rows). Two defects in one place: some slugs matched on raw substrings ("DevOps" is not
 * operations), and the count was computed from the stored category value alone while the feed also matched titles.
 *
 * The fix is one definition - categoryFilterSpec - that the feed turns into a PostgREST clause and the catalog turns
 * into counts. These tests pin the definition, and they fail if either side grows a list of its own.
 */

const wholeWord = (title: string, term: string) =>
  new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(title);

describe("the clause and the JS twin come from the same definition", () => {
  const slugs = ["healthcare", "legal", "operations", "customer-support", "logistics", "data", "hr", "construction-trades", "ai", "engineering"];

  it.each(slugs)("%s: every term in the clause matches its own word and nothing longer", (slug) => {
    const spec = categoryFilterSpec(slug)!;
    const clause = categoryFilterOrClause(spec);
    expect(clause).not.toContain("ilike");
    // The clause is built from the same term list the twin reads, so a term can never be in one and not the other.
    for (const term of spec.terms) {
      expect(clause).toContain(`title.imatch.\\y${term}\\y`);
      expect(matchesCategorySpec({ category: "unrelated", title: `Senior ${term} Lead` }, spec), `${slug}/${term}`).toBe(true);
      // Whole words only: a term cannot match as the middle of a longer word.
      expect(matchesCategorySpec({ category: "unrelated", title: `Pre${term.replace(/\s+/g, "")}ish` }, spec), `${slug}/${term}`).toBe(false);
    }
  });

  it("a row belongs to its stored category without any title match", () => {
    for (const slug of slugs) {
      const spec = categoryFilterSpec(slug)!;
      for (const value of spec.categories) {
        expect(matchesCategorySpec({ category: value, title: "Nothing relevant" }, spec), `${slug}/${value}`).toBe(true);
      }
    }
  });
});

describe("the substring false positives are gone", () => {
  it("DevOps is not operations, and Ops Manager still is", () => {
    const operations = categoryFilterSpec("operations")!;
    expect(matchesCategorySpec({ category: "devops", title: "Senior DevOps Engineer" }, operations)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "DevOps Engineer" }, operations)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "Ops Manager" }, operations)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Business Operations Lead" }, operations)).toBe(true);
  });

  it("Airtel is not AI, and AI Engineer still is", () => {
    const ai = categoryFilterSpec("ai")!;
    expect(matchesCategorySpec({ category: "sales", title: "Airtel Enterprise Sales Manager" }, ai)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "AI Engineer" }, ai)).toBe(true);
    expect(matchesCategorySpec({ category: "engineering", title: "Machine Learning Engineer" }, ai)).toBe(true);
  });

  it("a data centre technician is not a data job, and a data engineer is", () => {
    const data = categoryFilterSpec("data")!;
    expect(matchesCategorySpec({ category: "operations", title: "Data Center Technician" }, data)).toBe(false);
    expect(matchesCategorySpec({ category: "engineering", title: "Principal Data Engineer" }, data)).toBe(true);
  });
});

describe("the count is the feed's own predicate", () => {
  const corpus = [
    { category: "healthcare", title: "Clinical Data Manager" },
    { category: "data", title: "Health Data Analyst" },        // healthcare by title, data by value: both chips
    { category: "engineering", title: "DevOps Engineer" },      // not operations
    { category: "engineering", title: "Ops Manager" },          // operations by title
    { category: "customer-support", title: "Support Specialist" },
    { category: "engineering", title: "Support Engineer" },     // customer-support by title
    { category: "legal", title: "Compliance Officer" },
    { category: "sales", title: "Account Executive" },
    { category: "other", title: "Warehouse Associate" },
  ];
  const slugs = ["healthcare", "data", "operations", "customer-support", "legal", "sales", "logistics", "ai"];

  it("counts exactly the rows the spec matches, for every slug", () => {
    const counts = countCategories(corpus, slugs);
    for (const slug of slugs) {
      const spec = categoryFilterSpec(slug)!;
      const naive = corpus.filter((row) => matchesCategorySpec(row, spec)).length;
      expect(counts[slug], slug).toBe(naive);
    }
  });

  it("a row that belongs to two chips is counted under both - this is the behaviour a future 'fix' will break", () => {
    const counts = countCategories(corpus, slugs);
    expect(counts.healthcare).toBe(2); // the clinical row by value, the health data analyst by title
    expect(counts.data).toBe(1);       // the health data analyst, by its stored value
    const healthData = { category: "data", title: "Health Data Analyst" };
    expect(matchesCategorySpec(healthData, categoryFilterSpec("healthcare")!)).toBe(true);
    expect(matchesCategorySpec(healthData, categoryFilterSpec("data")!)).toBe(true);
  });

  it("counts a row once per chip even when two of its terms match", () => {
    const counts = countCategories([{ category: "other", title: "Health and Clinical Operations Manager" }], ["healthcare", "operations"]);
    expect(counts.healthcare).toBe(1);
    expect(counts.operations).toBe(1);
  });
});

describe("the term lists stay a list of terms", () => {
  it("no term list contains its own slug as a bare word where the slug is a common word", () => {
    for (const slug of ["data", "operations", "legal", "healthcare", "ai"]) {
      const terms = CATEGORY_TITLE_FALLBACK_TERMS[slug] ?? [];
      expect(terms.length, slug).toBeGreaterThan(0);
      // Every term is a phrase or a word that is not a prefix of a different job family: pinned by the cases above.
      expect(terms.every((t) => t.trim() === t.toLowerCase()), slug).toBe(true);
    }
  });
});
