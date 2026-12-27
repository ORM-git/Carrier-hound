import { describe, expect, it } from "vitest";
import { compareTaxonomyCoverage } from "@/lib/jobs/jobFunctionTaxonomyCoverage";

const curated = {
  Sales: { "Business Development": ["Business Development"], "Sales Management": ["Sales Manager"] },
  "Software/Internet/AI": { "Machine Learning & AI": ["AI Engineer"], "Backend Engineering": ["Java Engineer"] },
};

const row = (category: string, section: string, pill: string | null, jobs: number) => ({ category, section, pill, jobs });

describe("curated vocabulary against the live corpus", () => {
  it("reports no deny when every live function is named, and still counts the dead ends the sheet would show", () => {
    const report = compareTaxonomyCoverage(curated, [
      row("Sales", "Business Development", null, 100),
      row("Sales", "Business Development", "Business Development", 100),
      row("Software/Internet/AI", "Machine Learning & AI", null, 50),
      row("Software/Internet/AI", "Machine Learning & AI", "AI Engineer", 50),
    ]);
    expect(report.denies.category).toEqual([]);
    expect(report.denies.section).toEqual([]);
    expect(report.denies.pill).toEqual([]);
    expect(report.live.jobs).toBe(150);
    // Two curated sections and two curated pills carry no live jobs: shown as dead ends, not as denies.
    expect(report.deadEnds.sections).toHaveLength(2);
    expect(report.deadEnds.pills).toHaveLength(2);
  });

  it("names a live pill the definition does not carry, at the pill level only, with its job count", () => {
    const report = compareTaxonomyCoverage(curated, [
      row("Software/Internet/AI", "Machine Learning & AI", null, 60),
      row("Software/Internet/AI", "Machine Learning & AI", "AI Engineer", 59),
      row("Software/Internet/AI", "Machine Learning & AI", "Machine Learning, Infrastructure", 1),
    ]);
    expect(report.denies.pill).toEqual([
      { level: "pill", category: "Software/Internet/AI", section: "Machine Learning & AI", pill: "Machine Learning, Infrastructure", jobs: 1 },
    ]);
    expect(report.deniedJobs.pill).toBe(1);
    expect(report.denies.section).toEqual([]);
    expect(report.denies.category).toEqual([]);
  });

  it("charges a section the definition does not carry once, and a missing category its whole total", () => {
    const report = compareTaxonomyCoverage(curated, [
      row("Sales", "Business Development", null, 100),
      row("Sales", "Inside Sales", null, 20),
      row("Sales", "Inside Sales", "Retail Sales", 20),
      row("Healthcare", "Healthcare IT", null, 7),
    ]);
    // A missing category denies its sections too - both are real sheet options that would vanish - but the two levels
    // are counted separately so neither number is inflated by the other.
    expect(report.denies.section).toEqual([
      { level: "section", category: "Sales", section: "Inside Sales", pill: null, jobs: 20 },
      { level: "section", category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 7 },
    ]);
    expect(report.denies.category).toEqual([{ level: "category", category: "Healthcare", section: null, pill: null, jobs: 7 }]);
    expect(report.deniedJobs.section).toBe(27);
    expect(report.deniedJobs.category).toBe(7);
  });

  it("matches names the way the database does, ignoring case and surrounding space", () => {
    const report = compareTaxonomyCoverage(curated, [
      row(" sales ", "business development", null, 10),
      row("SALES", "Business Development", "business development", 10),
    ]);
    expect(report.denies.section).toEqual([]);
    expect(report.denies.pill).toEqual([]);
  });
});
