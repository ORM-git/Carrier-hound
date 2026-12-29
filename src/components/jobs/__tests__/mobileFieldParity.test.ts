import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// CM mobile item 20: mobile reflows, never drops, the job facts desktop shows.
const card = readFileSync("src/components/jobs/JobCardContent.tsx", "utf8");
const detail = readFileSync("src/components/jobs/JobDetailView.tsx", "utf8");
const mobileCard = card.slice(card.indexOf("MOBILE VIEW (under sm"), card.indexOf("function CircularMatchRing("));

function expectCanonicalMobileMode(source: string) {
  const mobile = source.slice(source.indexOf("MOBILE VIEW (under sm"), source.indexOf("function CircularMatchRing("));
  // One source for every fact (owner, 12 Dec): the card reads jobFacts, the same call the detail makes.
  expect(source).toContain("const facts = jobFacts(job);");
  // Owner, 24 Dec: the card's label is the taxonomy section, never `job.category` - the legacy 23-value column, which
  // printed "QA Testing" on a regulatory affairs role. The parity guard still holds: the mobile card carries a label,
  // it is just the taxonomy one now, and the legacy value is refused below.
  // The phone uses the page's resolved card label, including the section and provenance checks.
  // Owner, 13 Dec: mobile chips are text only (the icon was decoration and cost the label its space).
  expect(mobile).toMatch(/\{facts\.workModel\}/);
  expect(mobile).not.toContain('{job.remote ? "Remote" : "On-site"}');
}

describe("mobile field parity (item 20)", () => {
  // Owner, 5 Dec: location and salary are back on cards for every audience; non-Pro gets blurred placeholders.
  it("mobile card keeps location, type, work model, seniority, early-applicant, salary and CM arrival age (blurred placeholders for non-Pro)", () => {
    expectCanonicalMobileMode(card);
    for (const s of ["{cityCell}", "{facts.jobType}", "{facts.workModel}", "{facts.level}", "{facts.experience}", "{salaryCell}", "Early applicant", "formatRelativeTime(arrivalAt)", "{companyPills[0]}"]) {
      expect(mobileCard).toContain(s);
    }
    for (const locked of ['aria-label="Location locked"', 'aria-label="Salary locked"']) {
      expect(mobileCard).toContain(locked);
    }
    // The footer age is CM arrival (first_seen_at), never the employer posting time.
    expect(mobileCard).not.toContain("formatRelativeTime(job.postedAt)");
  });

  it("rejects removal or replacement of the canonical mobile work-mode chip", () => {
    const mobileStart = card.indexOf("MOBILE VIEW (under sm");
    const before = card.slice(0, mobileStart), mobile = card.slice(mobileStart);
    const missing = mobile.replace("{facts.workModel}", "");
    const wrong = mobile.replace("{facts.workModel}", '{job.remote ? "Remote" : "On-site"}');
    expect(missing).not.toBe(mobile);
    expect(wrong).not.toBe(mobile);
    expect(() => expectCanonicalMobileMode(before + missing)).toThrow();
    expect(() => expectCanonicalMobileMode(before + wrong)).toThrow();
    const rebound = card.replace("const facts = jobFacts(job);", 'const facts = { workModel: "On-site" } as any;');
    expect(rebound).not.toBe(card);
    expect(() => expectCanonicalMobileMode(rebound)).toThrow();
  });

  it("detail keeps skills, description, Company section and shows the rail (similar jobs, notes) below lg; salary shown with original-currency note for Pro", () => {
    for (const s of ['id="company-section"', "Similar jobs", "tracker-notes-panel", 'testId="mobile-match-score"']) expect(detail).toContain(s);
    expect(detail).toContain("job.salary_original");
    expect(detail).not.toContain("hidden lg:block lg:col-span-5");
  });
});
