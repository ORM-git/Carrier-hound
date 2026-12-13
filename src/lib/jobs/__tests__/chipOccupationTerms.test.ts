import { describe, expect, it } from "vitest";
import { categoryFilterSpec, matchesCategorySpec } from "../categoryTitleFallback";

/**
 * The rule this pins: a term earns its place if it names an occupation. A term that only names a department or a
 * sector is a qualifier and will match every role inside it. Measured 13 Dec - sales (nine occupation terms) 9.3%
 * disagreement with the stored category; operations (built on the bare word) 44%.
 */
// The stored category is deliberately a neutral value: this tests the TITLE terms, not the category field.
const match = (chip: string, title: string) => {
  const spec = categoryFilterSpec(chip, true);
  expect(spec, chip).not.toBeNull();
  return matchesCategorySpec({ title, category: "other" }, spec!);
};

describe("operations chip matches occupations, not departments", () => {
  it("keeps the operations occupations the chip exists for", () => {
    for (const t of ["Operations Manager", "Operations Analyst", "Head of Operations", "Director of Operations", "Operations Coordinator"]) {
      expect(match("operations", t), t).toBe(true);
    }
  });

  it("stops matching the qualifier use inside another department", () => {
    for (const t of [
      "People & Talent Operations Assistant",
      "Sales & Operations Development Program",
      "Foreman, Highway Maintenance Operations",
      "Overseas Social Media Operation",
    ]) {
      expect(match("operations", t), t).toBe(false);
    }
  });
});

describe("legal chip matches compliance occupations, not the compliance function", () => {
  it("keeps the compliance occupations", () => {
    for (const t of ["Compliance Officer", "Compliance Analyst", "Compliance Manager", "Compliance Specialist"]) {
      expect(match("legal", t), t).toBe(true);
    }
  });

  it("stops matching compliance as a function of an engineering role", () => {
    for (const t of ["Sr./Staff Compliance Engineer", "Compliance Testing Engineer"]) {
      expect(match("legal", t), t).toBe(false);
    }
  });
});

describe("retail keeps its sector word deliberately", () => {
  it("still matches retail jobs that the classifier files under sales", () => {
    // Decision, not oversight: a reader who clicks retail wants Retail Sales Associate, whatever the stored
    // category says. The chip answers the reader's question; the classifier field is a different object.
    expect(match("retail", "Retail Sales Associate")).toBe(true);
    expect(match("retail", "Retail Customer Service")).toBe(true);
  });
});
