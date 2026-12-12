import { describe, expect, it } from "vitest";
import { jobFunctionOrExpression, jobMatchesFunction } from "@/lib/jobs/jobFunctionFilter";
import { CATEGORY_TITLE_FALLBACK_TERMS, categoryValuesOrClause } from "@/lib/jobs/categoryTitleFallback";
import { readFileSync } from "node:fs";

/**
 * The category branch and the multi-select job-function filter used to define the same word two ways: the term list
 * said mobile-dev means mobile developer, ios, android, react native, flutter, and the function filter said "the title
 * contains mobile". Whichever path a request took decided what the reader got, and the function path served
 * "Clinical Partnerships Manager - Mobile, AL" and an AI engineer whose team was called Web&Mobile.
 *
 * One vocabulary: where a slug has a term list, the function filter uses it and adds no substring of its own.
 */
const has = (slug: string) => Object.prototype.hasOwnProperty.call(CATEGORY_TITLE_FALLBACK_TERMS, slug);

describe("the function filter speaks the term list's vocabulary", () => {
  it("mobile-dev carries no bare mobile substring", () => {
    const expr = jobFunctionOrExpression("mobile-dev")!;
    expect(expr).not.toMatch(/title\.ilike\.%mobile%/);
    expect(expr).toContain("title.imatch.\\ymobile developer\\y");
  });

  it("drops the place name and keeps the real mobile titles", () => {
    expect(jobMatchesFunction({ title: "Clinical Partnerships Manager - Mobile, AL", category: "healthcare" }, "mobile-dev")).toBe(false);
    expect(jobMatchesFunction({ title: "Agentic AI Engineer (Engineering, Web&Mobile Team)", category: "ai" }, "mobile-dev")).toBe(false);
    expect(jobMatchesFunction({ title: "Senior Software Engineer, Android", category: "engineering" }, "mobile-dev")).toBe(true);
    expect(jobMatchesFunction({ title: "Senior Mobile React Native Developer", category: "engineering" }, "mobile-dev")).toBe(true);
  });

  it.each(["hr", "logistics", "marketing", "cyber-security", "data-analytics"])(
    "%s adds no substring hint the term list does not have",
    (slug) => {
      const expr = jobFunctionOrExpression(slug)!;
      if (!has(slug)) return; // no term list: its hints stay as they are, by decision
      for (const phrase of CATEGORY_TITLE_FALLBACK_TERMS[slug]) {
        expect(expr).toContain(`title.imatch.\\y${phrase}\\y`);
      }
      expect(expr).not.toMatch(/title\.ilike\.%[a-z ]{1,4}%/);
    }
  );

  it("data keeps the database administrator and drops the data center technician", () => {
    // Both rows are in the sourceVisibility fixture. 108 was in category=data before the vocabulary was unified
    // (matched by the old bare %database% substring), so the phrase "database" has to keep matching it; 102-style
    // "Data Center Technician" is the substring that must not come back.
    expect(jobMatchesFunction({ title: "Database Administrator", category: "engineering" }, "data")).toBe(true);
    expect(jobMatchesFunction({ title: "Data Center Technician", category: "engineering" }, "data")).toBe(false);
    expect(jobMatchesFunction({ title: "Senior Data Engineer", category: "engineering" }, "data")).toBe(true);
  });

  it("leaves a slug with no term list on its existing hints", () => {
    expect(has("qa-testing")).toBe(false);
    expect(jobFunctionOrExpression("qa-testing")).toContain("quality assurance");
  });

  it("keeps multi-select and no-filter behaviour untouched", () => {
    const multi = jobFunctionOrExpression("mobile-dev,hr")!;
    expect(multi).toContain("category.in.(mobile-dev");
    expect(multi).toContain("title.imatch.\\yrecruiter\\y");
    expect(jobFunctionOrExpression("")).toBeNull();
    expect(jobFunctionOrExpression("all")).toBeNull();
    expect(jobMatchesFunction({ title: "Anything" }, "")).toBe(true);
  });
});

describe("the hardcoded category branches speak it too", () => {
  it("compiles cyber-security to category equality plus phrases, never a substring", () => {
    const clause = categoryValuesOrClause("cyber-security")!;
    expect(clause.startsWith("category.in.(cyber-security")).toBe(true);
    expect(clause).toContain("title.imatch.\\ysecurity engineer\\y");
    expect(clause).not.toContain("ilike");
  });

  it("a Security Guard row no longer matches cyber-security by title", () => {
    for (const t of ["Security Guard - Full time - ADESA Franklin", "Senior Product Marketing Manager - AI Security"]) {
      expect(jobMatchesFunction({ title: t, category: "other" }, "cyber-security")).toBe(false);
    }
    expect(jobMatchesFunction({ title: "Staff Product Security Engineer", category: "devops" }, "cyber-security")).toBe(true);
  });

  it("the search route no longer carries its own security, data or health substrings", () => {
    const src = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    for (const bad of ["title.ilike.%security%", "title.ilike.%data %", "title.ilike.%health%", "title.ilike.%legal%", "title.ilike.%support%", "title.ilike.%operation%"]) {
      expect(src).not.toContain(bad);
    }
    expect(src).toContain("categoryValuesOrClause");
  });
});
