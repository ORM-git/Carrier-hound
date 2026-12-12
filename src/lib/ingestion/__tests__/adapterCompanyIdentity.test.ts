/**
 * A company field names an employer, never the source that carried the row.
 * Measured defect, 12 Dec 2026: 11 "companies" with 2,184 active jobs were feed brands, not employers.
 */
import { describe, expect, it } from "vitest";
import { isSourceSelfCompany } from "../../../../scripts/utils/sourceSelfName";

const arbeitnow = { type: "arbeitnow", target: "https://www.arbeitnow.com/api/job-board-api", name: "Arbeitnow" } as never;

describe("isSourceSelfCompany", () => {
  it.each(["Arbeitnow", "arbeitnow", "Weekday", "Weekday 1", "Cxg", "Huzzle", "Jobgether", "Jobtome"])(
    "rejects the feed's own identity: %s",
    (company) => {
      expect(isSourceSelfCompany(company, arbeitnow)).toBe(true);
    }
  );

  it.each(["Shine", "Upwork", "Adzuna", "Built In", "Y Combinator", "Jobscan", "Woodhouse Day Spa", "Burson Global"])(
    "keeps a real employer whose name happens to look like a board: %s",
    (company) => {
      expect(isSourceSelfCompany(company, arbeitnow)).toBe(false);
    }
  );

  it("keeps a per-company board's own name: 20,063 boards are named after the employer they scrape", () => {
    // Production shape: {name: "1Password", type: "ashby", target: "1password"}. Its rows say 1Password,
    // and that is the employer, not the source talking about itself.
    expect(isSourceSelfCompany("1Password", { type: "ashby", target: "1password", name: "1Password" } as never)).toBe(false);
    expect(isSourceSelfCompany("Acme", { type: "greenhouse", target: "acme", name: "Acme (Greenhouse)" } as never)).toBe(false);
    expect(isSourceSelfCompany("Greenhouse", { type: "greenhouse", target: "acme", name: "Acme (Greenhouse)" } as never)).toBe(false);
    // The in-tree Fixture case QA cited: a per-company source named Fixture keeps its own rows.
    expect(isSourceSelfCompany("Fixture", { type: "fixture", target: "fixture", name: "Fixture" } as never)).toBe(false);
  });

  it("rejects the source's own identity for a multi-employer feed", () => {
    expect(isSourceSelfCompany("Arbeitnow", { type: "arbeitnow", target: "https://www.arbeitnow.com/api", name: "Arbeitnow" } as never)).toBe(true);
    expect(isSourceSelfCompany("arbeitnow", { type: "arbeitnow", target: "arbeitnow", name: "Feed" } as never)).toBe(true);
  });

  it("an empty or missing company is not treated as the source's own name", () => {
    expect(isSourceSelfCompany("", arbeitnow)).toBe(false);
  });
});
