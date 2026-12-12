import { describe, expect, it } from "vitest";
import { parseResumeText, splitPositionLine } from "../parser";

/**
 * Owner report, 12 Dec, on a live upload: "Acme Payments - Senior Backend Engineer (2021 - present)" came back as
 * role "Acme Payments", company "Senior Backend Engineer (" - the two facts swapped and the company truncated at the
 * opening bracket of the date range. Both fields feed the score and both render on the profile, so a confident swap is
 * worse than a flagged guess.
 *
 * Each shape people actually write is pinned here, not only the one he hit.
 */
describe("company and role from a position line", () => {
  it("Company - Title (dates): the failing case, both facts the right way round", () => {
    expect(splitPositionLine("Acme Payments - Senior Backend Engineer (")).toEqual({
      role: "Senior Backend Engineer",
      company: "Acme Payments",
      confident: true,
    });
  });

  it("Title - Company (dates): the same shape in the other order", () => {
    expect(splitPositionLine("Senior Backend Engineer - Acme Payments (")).toEqual({
      role: "Senior Backend Engineer",
      company: "Acme Payments",
      confident: true,
    });
  });

  it("Title at Company", () => {
    expect(splitPositionLine("Senior Backend Engineer at Acme Payments")).toEqual({
      role: "Senior Backend Engineer",
      company: "Acme Payments",
      confident: true,
    });
  });

  it("Title, Company and Company, Title", () => {
    expect(splitPositionLine("Senior Backend Engineer, Northwind Data")).toEqual({
      role: "Senior Backend Engineer",
      company: "Northwind Data",
      confident: true,
    });
    expect(splitPositionLine("Northwind Data, Senior Backend Engineer")).toEqual({
      role: "Senior Backend Engineer",
      company: "Northwind Data",
      confident: true,
    });
  });

  it("an organisation word alone is enough to name the employer", () => {
    expect(splitPositionLine("Acme Payments Pvt Ltd - Backend Engineer")).toEqual({
      role: "Backend Engineer",
      company: "Acme Payments Pvt Ltd",
      confident: true,
    });
  });

  it("keeps a hyphenated title together instead of splitting it", () => {
    expect(splitPositionLine("Full-Stack Engineer - Acme Payments")).toEqual({
      role: "Full-Stack Engineer",
      company: "Acme Payments",
      confident: true,
    });
  });

  it("says it guessed when nothing in the line decides the order", () => {
    // No role word and no organisation word on either side: keep the written order and flag it rather than present it.
    expect(splitPositionLine("Zeta - Q4 Contract")).toEqual({
      role: "Zeta",
      company: "Q4 Contract",
      confident: false,
    });
  });

  it("never leaves half a bracket on a field", () => {
    for (const raw of ["Acme Payments - Senior Backend Engineer (", "Acme Payments - Senior Backend Engineer ["]) {
      const { role, company } = splitPositionLine(raw);
      expect(role).not.toMatch(/[([\]]/);
      expect(company).not.toMatch(/[([\]]/);
      expect(role.endsWith(" ")).toBe(false);
      expect(company.endsWith(" ")).toBe(false);
    }
  });
});

const RESUME = `Aarav Mehta
aarav.mehta@example.com
Senior Backend Engineer

Summary
Backend engineer with eight years building payment and data pipelines, including ETL work.

Skills
TypeScript, Node.js, PostgreSQL, Redis, Docker, Kubernetes, AWS, GraphQL, Python, ETL

Experience
Acme Payments - Senior Backend Engineer (2021 - present)
- Led the ledger migration to PostgreSQL and cut settlement latency by 40%.
- Built the ETL pipeline that reconciles 2M rows a day.

Northwind Data - Backend Engineer (2018 - 2021)
- Built the ingestion service behind the reporting product.

Education
B.Tech, Computer Science, VIT Vellore, 2014 - 2018
`;

describe("the uploaded resume from the live report", () => {
  it("reads both positions with company and role the right way round", () => {
    const { profile } = parseResumeText(RESUME);
    expect(profile.experience.map((e) => [e.company, e.role])).toEqual([
      ["Acme Payments", "Senior Backend Engineer"],
      ["Northwind Data", "Backend Engineer"],
    ]);
    expect(profile.experience.map((e) => [e.startDate, e.endDate])).toEqual([
      ["2021", "present"],
      ["2018", "2021"],
    ]);
    // Read, not guessed: a clean line needs no review flag for the order.
    expect(profile.experience.every((e) => !e.reviewNote)).toBe(true);
  });

  it("keeps the rest of the parse intact", () => {
    const { profile } = parseResumeText(RESUME);
    expect(profile.name).toBe("Aarav Mehta");
    expect(profile.email).toBe("aarav.mehta@example.com");
    expect(profile.experience).toHaveLength(2);
    expect(profile.education).toHaveLength(1);
    expect(profile.skills.join(" ")).toMatch(/ETL/i);
  });
});

describe("company on one line, title on the next", () => {
  const parse = (text: string) => parseResumeText(`Aarav Mehta\naarav@example.com\n\nSummary\nBackend engineer with eight years of payments work.\n\nSkills\nTypeScript, Node.js, PostgreSQL\n\nExperience\n${text}\n- Built the reconciliation pipeline that the team still runs.\n\nEducation\nB.Tech, Computer Science, VIT Vellore, 2014 - 2018\n`).profile.experience;

  it("company above, title with the dates", () => {
    expect(parse("Acme Payments\nSenior Backend Engineer (2021 - present)").map((e) => [e.company, e.role])).toEqual([
      ["Acme Payments", "Senior Backend Engineer"],
    ]);
  });

  it("title above, company with the dates", () => {
    expect(parse("Senior Backend Engineer\nAcme Payments (2021 - present)").map((e) => [e.company, e.role])).toEqual([
      ["Acme Payments", "Senior Backend Engineer"],
    ]);
  });

  it("dates on the company line, title below", () => {
    expect(parse("Acme Payments (2021 - present)\nSenior Backend Engineer").map((e) => [e.company, e.role])).toEqual([
      ["Acme Payments", "Senior Backend Engineer"],
    ]);
  });
});

/**
 * Owner, 12 Dec: one value on a line used to go to Role, so "Acme Payments, 2021 - present" showed a company name in
 * the Role field. The field is now chosen by evidence, in this order, and the amber flag stays either way.
 */
describe("one value on the line: which field it belongs in", () => {
  const parse = (positionLine: string) =>
    parseResumeText(`Aarav Mehta\naarav@example.com\n\nSummary\nBackend engineer with eight years of payments work.\n\nSkills\nTypeScript, Node.js, PostgreSQL\n\nExperience\n${positionLine}\n- Built the reconciliation pipeline that the team still runs.\n\nEducation\nB.Tech, Computer Science, VIT Vellore, 2014 - 2018\n`).profile.experience;

  it("a plain company name goes to Company, and Role stays the placeholder", () => {
    const [position] = parse("Acme Payments, 2021 - present");
    expect(position.company).toBe("Acme Payments");
    expect(position.role).toBe("Role Title (Needs Confirmation)");
    // Flagged: where it landed is a rule, not a fact the resume stated.
    expect(position.needsReview).toBe(true);
  });

  it("a title with no company marker goes to Role", () => {
    const [position] = parse("Senior Backend Engineer, 2021 - present");
    expect(position.role).toBe("Senior Backend Engineer");
    expect(position.company).toBe("Company Name (Needs Confirmation)");
    expect(position.needsReview).toBe(true);
  });

  it("a company marker beats a role word: Analyst Solutions Ltd is an employer", () => {
    const [position] = parse("Analyst Solutions Ltd, 2021 - present");
    expect(position.company).toBe("Analyst Solutions Ltd");
    expect(position.role).toBe("Role Title (Needs Confirmation)");
    expect(position.needsReview).toBe(true);
  });

  it("a role word with no marker still lands in Role, and the split function agrees", () => {
    expect(splitPositionLine("Senior Backend Engineer")).toEqual({ role: "Senior Backend Engineer", company: "", confident: false });
    expect(splitPositionLine("Acme Payments")).toEqual({ role: "", company: "Acme Payments", confident: false });
    expect(splitPositionLine("Engineering Solutions Ltd")).toEqual({ role: "", company: "Engineering Solutions Ltd", confident: false });
  });
});
