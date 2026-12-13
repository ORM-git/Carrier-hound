import { describe, expect, it } from "vitest";
import { extractJobExperience } from "../jobExperience";

/**
 * Fixtures are the shapes live job ads actually use (13 Dec 2026). The point of the module is the job side of a
 * comparison the score has never made: today it reads the candidate's years and the job's TITLE, and never what the
 * ad asks for, so "7+ years" and "new grad" score the same for the same candidate.
 */
describe("years the ad asks for", () => {
  it("reads a plus form", () => {
    const r = extractJobExperience({ title: "Backend Engineer", description: "You have 5+ years of experience building services." });
    expect(r.requiredYearsMin).toBe(5);
    expect(r.requiredYearsMax).toBeNull();
  });

  it("reads a range", () => {
    const r = extractJobExperience({ title: "Designer", description: "3-5 years of product design experience required." });
    expect(r.requiredYearsMin).toBe(3);
    expect(r.requiredYearsMax).toBe(5);
  });

  it("reads a minimum form", () => {
    const r = extractJobExperience({ title: "Analyst", description: "A minimum of 7 years in analytics is required." });
    expect(r.requiredYearsMin).toBe(7);
  });

  it("reads years of experience without a qualifier", () => {
    const r = extractJobExperience({ title: "Counsel", description: "8 years experience in commercial litigation." });
    expect(r.requiredYearsMin).toBe(8);
  });

  it("reads a hyphenated en dash range", () => {
    const r = extractJobExperience({ title: "PM", description: "We are looking for 2–4 years of product experience." });
    expect(r.requiredYearsMin).toBe(2);
    expect(r.requiredYearsMax).toBe(4);
  });

  it("returns null rather than guessing when the ad states no years", () => {
    const r = extractJobExperience({ title: "Engineer", description: "Build things with the team. Great benefits." });
    expect(r.requiredYearsMin).toBeNull();
    expect(r.yearsSource).toBeNull();
  });

  it("ignores a number that is not years of experience", () => {
    const r = extractJobExperience({ title: "Nurse", description: "12 hour shifts, 3 days a week, 401k match." });
    expect(r.requiredYearsMin).toBeNull();
  });
});

describe("seniority the ad states", () => {
  it("reads an intern title", () => {
    expect(extractJobExperience({ title: "Software Engineering Intern" }).seniority).toBe("intern");
  });

  it("reads a junior title", () => {
    expect(extractJobExperience({ title: "Junior Data Analyst" }).seniority).toBe("entry");
  });

  it("reads a staff or principal title as lead", () => {
    expect(extractJobExperience({ title: "Staff Software Engineer" }).seniority).toBe("lead");
    expect(extractJobExperience({ title: "Principal Engineer" }).seniority).toBe("lead");
  });

  it("reads a senior title", () => {
    expect(extractJobExperience({ title: "Senior Backend Engineer" }).seniority).toBe("senior");
  });

  it("falls back to the body when the title states nothing", () => {
    const r = extractJobExperience({ title: "Backend Engineer", description: "This is a senior-level role on the payments team." });
    expect(r.seniority).toBe("senior");
    expect(r.senioritySource).toBe("description");
  });

  it("lets the title win over the body and says so", () => {
    const r = extractJobExperience({ title: "Senior Engineer", description: "We also hire entry-level engineers." });
    expect(r.seniority).toBe("senior");
    expect(r.senioritySource).toBe("title");
  });

  it("returns null when neither states a level", () => {
    const r = extractJobExperience({ title: "Backend Engineer", description: "Build services with the team." });
    expect(r.seniority).toBeNull();
    expect(r.senioritySource).toBeNull();
  });
});
