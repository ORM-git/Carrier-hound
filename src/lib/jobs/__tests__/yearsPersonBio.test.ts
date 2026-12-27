import { describe, expect, it } from "vitest";
import { seniorityExperience } from "@/lib/jobs/seniorityExperience";

/**
 * A biography line is not a requirement (27 Dec 2026).
 *
 * Measured on the 2,000-row scoring fixture: an LLM Engineer posting introduces its leadership as a bulleted bio, and
 * "Marusa Fasano [CFO/Legal] - 25+ years in Finance, Strategy, M&A - Ex-CFO @Curatible" was read as the role's
 * requirement - the job scored on a CFO's career, at the 25-year junk cap.
 *
 * The guard gates acceptance, not one branch of it. Its first cut only replaced the word "experience" in the
 * requirement test, so a bio written WITH that word - "Former CFO with 20+ years of experience" - was still accepted,
 * which is most bios. That case is pinned first below, because it is the shape the arm exists for and the shape it
 * missed.
 */
const BIO =
  "Meet the team. Thomas Lacroix [Co-founder & CMO] • 8+ years in Customer Acquisition & E-commerce Growth • " +
  "Serial-entrepreneur: Curatible (sold to Blackstone) and MTK Digital (exited / 0->$20m revenue). " +
  "Marusa Fasano [CFO/Legal] • 25+ years in Finance, Strategy, M&A • Ex-CFO/M&A @Curatible (exited to Blackstone).";

describe("a bio block does not state the role's years", () => {
  it("reads nothing from a bio that says experience, the shape the first cut missed", () => {
    expect(seniorityExperience({ title: "Finance Manager", description: "Former CFO with 20+ years of experience in financial leadership." }).years.min).toBeNull();
  });

  it("reads nothing from a leadership bio whose bullets carry years", () => {
    expect(seniorityExperience({ title: "LLM Engineer", description: BIO }).years.min).toBeNull();
  });

  it("reads nothing from a single bio line with a former title", () => {
    expect(seniorityExperience({ title: "Engineer", description: "Priya Raman, formerly VP Engineering • 12+ years in platform work" }).years.min).toBeNull();
  });

  it("still reads the requirement list in the same posting, which has no bio marker", () => {
    const description = `${BIO}\n\nWhat you bring: 5+ years building production machine learning systems.`;
    expect(seniorityExperience({ title: "LLM Engineer", description }).years.min).toBe(5);
  });
});

describe("a requirement is still a requirement", () => {
  it("keeps a plain candidate requirement", () => {
    expect(seniorityExperience({ title: "Backend Engineer", description: "A backend engineer with 5+ years of experience building services." }).years.min).toBe(5);
  });

  it("keeps a requirement stated beside a CPA line", () => {
    // MBA/CPA/CFA/PMP/PhD as bio markers dropped 24 fixture rows, every one a real requirement. These three are them.
    const description = "You are a graduate with CPA license or equivalent. You have a minimum of 5 years of overall experience.";
    expect(seniorityExperience({ title: "Senior Accountant", description }).years.min).toBe(5);
  });

  it("keeps a requirement stated beside an MBA preference", () => {
    const description = "MBA, CPA, CFA is often preferred. Have 6-8 years of experience in strategic finance, FP&A or investment banking.";
    expect(seniorityExperience({ title: "Strategic Finance Manager", description }).years).toMatchObject({ min: 6, max: 8 });
  });

  it("keeps a requirement stated beside a degree line", () => {
    const description = "BS/MS in Computer Science or a closely related field and 4+ years of relevant industry experience, or PhD with 2+ years.";
    expect(seniorityExperience({ title: "Software Engineer", description }).years.min).toBe(4);
  });

  it("keeps a requirement beside a bracketed eligibility label", () => {
    // "[External Only]" is a bracketed label that names no person, so it must not read as a bio.
    const description = "[External Only] 2+ years of experience in account management, B2B sales, or customer success.";
    expect(seniorityExperience({ title: "Account Manager", description }).years.min).toBe(2);
  });
});
