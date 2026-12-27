import { describe, expect, it } from "vitest";
import { extractorVersion, seniorityExperience, seniorityExperienceIngestColumns } from "../seniorityExperience";

describe("seniorityExperience (checklist #16)", () => {
  it("reads the level from job_type internship with provenance", () => {
    const r = seniorityExperience({ title: "Software Engineer", job_type: "internship" });
    expect(r.level).toEqual({ value: "intern", evidence: { provenance: "job_type", signal: "job_type:internship" } });
  });

  it("reads the level from a title keyword, director priority first", () => {
    expect(seniorityExperience({ title: "Senior Director of Engineering" }).level.value).toBe("director");
    expect(seniorityExperience({ title: "Staff Software Engineer" }).level.value).toBe("lead");
    expect(seniorityExperience({ title: "Junior Analyst" }).level.value).toBe("entry");
  });

  it("never persists the display-default mid: no signal means level null plus unknown", () => {
    const r = seniorityExperience({ title: "Software Engineer" });
    expect(r.level.value).toBeNull();
    expect(r.level.evidence).toBeNull();
    expect(r.unknown).toContainEqual({ field: "level", reason: "no_level_signal" });
  });

  it("parses a years range with an experience word, keeping the exact fragment", () => {
    const r = seniorityExperience({ description: "Looking for 3-5 years of experience in payments." });
    expect(r.years.min).toBe(3);
    expect(r.years.max).toBe(5);
    expect(r.years.evidence[0]).toEqual({ provenance: "description_text", sourceText: "3-5 years" });
  });

  it("parses open bounds: N+ years and at least / up to", () => {
    expect(seniorityExperience({ description: "5+ years experience required." }).years).toMatchObject({ min: 5, max: null });
    expect(seniorityExperience({ description: "At least 2 years of relevant experience." }).years).toMatchObject({ min: 2, max: null });
    expect(seniorityExperience({ description: "Up to 4 years of experience." }).years).toMatchObject({ min: null, max: 4 });
  });

  it("ignores a years number with no experience word nearby", () => {
    const r = seniorityExperience({ description: "Founded 5 years ago, we ship to 3-4 countries." });
    expect(r.years.min).toBeNull();
    expect(r.years.max).toBeNull();
    expect(r.unknown).toContainEqual({ field: "years", reason: "not_stated" });
  });

  it("reports not_stated when the description says nothing about years", () => {
    const r = seniorityExperience({ description: "Build delightful UIs with us." });
    expect(r.years.min).toBeNull();
    expect(r.unknown).toContainEqual({ field: "years", reason: "not_stated" });
  });

  it("keeps a contradictory pair in conflicts and sets neither bound", () => {
    const r = seniorityExperience({ description: "8-2 years of experience wanted." });
    expect(r.years.min).toBeNull();
    expect(r.years.max).toBeNull();
    expect(r.conflicts).toEqual([{ field: "years", reason: "min_exceeds_max", min: 8, max: 2 }]);
  });

  it("reads a years requirement written in words, keeping the source's own words", () => {
    // The live Five9 posting (Senior CPQ Developer) that produced "Not stated by this job" on the detail
    // page: four spelled-out statements, no digits anywhere.
    const r = seniorityExperience({
      description:
        "The ideal candidate is a senior business systems professional with seven or more years of experience, " +
        "including at least five years of hands-on Salesforce development, at least three years of hands-on CPQ " +
        "implementation or development, and at least two years of Experience Cloud development.",
    });
    // Every statement is read and the HIGHEST stated minimum is the requirement (owner, 15 Dec): the posting
    // asks for seven years and then lists five, three and two for sub-skills, so seven is the bar.
    expect(r.years.min).toBe(7);
    expect(r.years.evidence.map((e) => e.sourceText).sort()).toEqual([
      "at least five years",
      "at least three years",
      "at least two years",
      "seven or more years",
    ]);
  });

  it("reads a word range, and a word minimum", () => {
    expect(seniorityExperience({ description: "One to two years of SDR or sales experience, ideally at a startup." }).years)
      .toMatchObject({ min: 1, max: 2 });
    expect(seniorityExperience({ description: "Minimum five years of experience working in a Helpdesk environment." }).years)
      .toMatchObject({ min: 5, max: null });
  });

  it("ignores a word-number years sentence that is about the company", () => {
    const r = seniorityExperience({ description: "We have been operating for over twenty years, serving clients worldwide." });
    expect(r.years.min).toBeNull();
    expect(r.years.max).toBeNull();
  });

  it("takes the highest stated minimum, not the lowest", () => {
    const r = seniorityExperience({ description: "6+ years of experience as a developer. Minimum of one year experience in a customer-facing role." });
    expect(r.years.min).toBe(6);
    expect(r.years.max).toBeNull();
  });

  it("never returns a minimum above the maximum, which violates jobs_experience_years_ordered", () => {
    // Two separate statements, neither wrong on its own: the role demands seven years, and a sub-skill says up to
    // four. The totals would invert to (7, 4), and the write dies on the check constraint - 28 job writes on the
    // 04:17Z fire (15 Dec) failed that way with "new row for relation jobs violates check constraint".
    const description = "7+ years of experience required. Up to 4 years of experience with our internal tooling.";
    const r = seniorityExperience({ description });
    expect(r.years.min).toBe(7);
    expect(r.years.max).toBeNull();
    expect(r.conflicts.some((c) => c.field === "years")).toBe(true);
    // The invariant, asserted unconditionally: an assertion inside a condition that is false in the very case being
    // tested reads as coverage without being any. These are the columns the job write actually carries.
    const cols = seniorityExperienceIngestColumns({ description });
    expect(cols.experience_years_min).toBe(7);
    expect(cols.experience_years_max).toBeNull();
    expect(
      cols.experience_years_max === null || (cols.experience_years_min ?? 0) <= cols.experience_years_max,
    ).toBe(true);
  });

  it("ignores a years figure above the junk ceiling", () => {
    const r = seniorityExperience({ description: "Our platform team has 30+ years of experience shipping payroll software. You need 5+ years of experience." });
    expect(r.years.min).toBe(5);
  });

  it("does not take a statement that offers something instead of the years", () => {
    const r = seniorityExperience({ description: "8+ years of experience or equivalent hands-on work. 3+ years of experience with Node." });
    expect(r.years.min).toBe(3);
  });

  it("rejects implausible bounds", () => {
    const r = seniorityExperience({ description: "75 years of experience needed." });
    expect(r.years.min).toBeNull();
    expect(r.years.max).toBeNull();
  });

  it("ingest columns carry level, bounds, the full contract and its version", () => {
    const r = seniorityExperienceIngestColumns({ title: "Senior Backend Engineer", description: "4+ years of experience in Go." });
    expect(r.seniority_level).toBe("senior");
    expect(r.experience_years_min).toBe(4);
    expect(r.experience_years_max).toBeNull();
    expect(r.seniority_experience_version).toBe(extractorVersion);
    expect(r.seniority_experience.contractVersion).toBe(extractorVersion);
  });
});

describe("company-history sentences (QA 6 Dec)", () => {
  it("skips a years claim about the company, not the candidate", () => {
    const r = seniorityExperience({ description: "With 20+ years of experience in logistics, our company is a market leader." });
    expect(r.years.min).toBeNull();
    expect(r.years.max).toBeNull();
    expect(r.unknown).toContainEqual({ field: "years", reason: "not_stated" });
  });

  it("skips we/our phrasing and the over-the-years idiom", () => {
    expect(seniorityExperience({ description: "We have 15 years of experience building teams." }).years.min).toBeNull();
    expect(seniorityExperience({ description: "Over the years we gained 30 years of experience." }).years.min).toBeNull();
  });

  it("still reads a plain candidate requirement", () => {
    const r = seniorityExperience({ description: "3-5 years of experience in payments required." });
    expect(r.years.min).toBe(3);
    expect(r.years.max).toBe(5);
  });
});

describe("employer claims vs candidate requirements (14 Dec)", () => {
  it("does not read the company's age as a requirement", () => {
    const r = seniorityExperience({
      description:
        "Anovia is an industry-leading technology outsourcing support provider. Operating for over 20 years, we specialize in workflow and knowledge processes.",
    });
    expect(r.years.min).toBeNull();
    expect(r.years.max).toBeNull();
  });

  it("keeps a candidate requirement phrased with we", () => {
    expect(seniorityExperience({ description: "We need 5-8 years of experience." }).years).toMatchObject({ min: 5, max: 8 });
  });

  it("reads the requirement sentence after a company-history sentence", () => {
    const r = seniorityExperience({
      description:
        "Operating for over 20 years, we specialize in support. This role needs 5+ years of experience in networking.",
    });
    expect(r.years).toMatchObject({ min: 5, max: null });
  });

  it("reads a plain 'N years of experience' with no other bound wording", () => {
    expect(seniorityExperience({ description: "5 years of experience required." }).years).toMatchObject({ min: 5, max: 5 });
  });
});
