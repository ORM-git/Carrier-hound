import { describe, expect, it } from "vitest";
import { extractJobSkills, isNeighbourMention, titleAbbreviations } from "../skillExtraction";

/**
 * Two classes of wrong skill found in live filled rows on 13 Dec 2026, kept as fixtures because both shapes recur
 * thousands of times in the corpus and both are reader-visible: a wrongly assigned skill makes the live skills
 * filter exclude a job that should have been kept.
 */
describe("a description defining the job title's own abbreviation", () => {
  const title = "Services Engagement Manager - China R&D and Quality Services";
  const body = `The Role The Services Engagement Manager (SEM) is responsible for setting our R&D and Quality Cloud customers up for success and representing the entire value chain. You will work with customers and partners across the region.`;

  it("records (SEM) as an abbreviation of the title", () => {
    expect(titleAbbreviations(title, body).has("sem")).toBe(true);
  });

  it("does not yield SEM as a skill", () => {
    const out = extractJobSkills({ title, description: body, company: "Veeva Systems" });
    expect(out.skills).not.toContain("SEM");
    expect(out.titleAbbrevRejected).toBeGreaterThan(0);
  });

  it("still yields a real technology the body names", () => {
    const out = extractJobSkills({ title, description: `${body} You will use Salesforce daily.`, company: "Veeva Systems" });
    expect(out.skills).toContain("Salesforce");
  });
});

describe("a function named as a neighbour of the role", () => {
  const title = "Product Application Scientist, EMEA";
  const body = `Working at the intersection of Product Management, R&D, Commercial, and Field Support, you will serve as the regional scientist supporting customers across EMEA.`;

  it("recognises the collaboration cue", () => {
    const at = body.indexOf("Product Management");
    expect(isNeighbourMention(body, at)).toBe(true);
  });

  it("does not yield Product Management as a skill", () => {
    const out = extractJobSkills({ title, description: body, company: "Alamar Biosciences" });
    expect(out.skills).not.toContain("Product Management");
    expect(out.neighbourRejected).toBeGreaterThan(0);
  });

  it("does not treat a skill elsewhere in the same sentence as a neighbour", () => {
    const text = "You will partner with the sales team and use Python daily.";
    const at = text.indexOf("Python");
    expect(isNeighbourMention(text, at)).toBe(false);
  });
});

/**
 * A blurb with no heading is not requirements (13 Dec 2026).
 *
 * `excludeCompanySections` only skips a section a heading introduces, and most descriptions have no headings, so the
 * whole body arrived as one "other" section. Live rows from that: a Behaviour Technician claiming `Payroll`, a CDL
 * driver `SAP`, an Account Executive the employer's own customer logos, and a Business Development Rep
 * `Machine Learning` from the phrase "the Platform for AI Success".
 */
