/**
 * SPEC 26, merge half (29 Dec 2026): the two evidence sets are unioned, not chosen between.
 *
 * Picking the model's set when it answered dropped every role the rules found and the model did not; picking the rules'
 * set dropped roles only the model found. The rule is fuller evidence: one entry per (role, company), the model
 * enriching a role both sides found rather than replacing it, and a role only one side found kept as that side wrote it.
 *
 * Years are NOT re-derived here - they come from the union of ranges in mergeAiProfile.
 */
import { describe, expect, it } from "vitest";
import { EMPTY_RESUME_PROFILE, mergeAiProfile, parseResumeProfileRules } from "../resumeProfile";

const FOUR_ROLES = [
  "Priya Nair",
  "Experience",
  "Principal Engineer | Razorpay | Jan 2024 - Present",
  "Senior Engineer | Razorpay | Jan 2021 - Dec 2023",
  "Backend Engineer | Freshworks | Jun 2017 - Dec 2020",
  "Intern | Zoho | Jan 2017 - May 2017",
  "Skills",
  "TypeScript, Go",
].join("\n");

const NOW = new Date("2026-12-29T00:00:00Z");
const rolesOf = (profile: { experience?: Array<{ role: string }> }) => (profile.experience ?? []).map((e) => e.role);

describe("SPEC 26 merge: the union of both evidence sets", () => {
  it("(a) four rules roles plus one model role the rules already found is still four, each once", () => {
    const rules = parseResumeProfileRules(FOUR_ROLES, NOW);
    expect(rules.experience?.length).toBe(4);

    const merged = mergeAiProfile(
      {
        experience: [
          { role: "Backend Engineer", company: "Freshworks", startDate: "Jun 2017", endDate: "Dec 2020", bullets: ["Built the billing service."] },
        ],
      } as any,
      rules,
      NOW
    );
    expect(merged.experience?.length).toBe(4);
    expect(new Set(rolesOf(merged)).size).toBe(4);
    // The model's bullets land on its own role.
    const backend = merged.experience!.find((e) => /backend engineer/i.test(e.role));
    expect(backend?.bullets).toEqual(["Built the billing service."]);
  });

  it("(b) a role in both sources appears once and keeps the model's bullets, whatever the case and spacing", () => {
    const rules = parseResumeProfileRules(FOUR_ROLES, NOW);
    const merged = mergeAiProfile(
      {
        experience: [
          // Same job, different case and spacing, and with the model's own bullets.
          { role: "backend  engineer", company: " FRESHWORKS ", startDate: "Jun 2017", endDate: "Dec 2020", bullets: ["Led the migration."] },
        ],
      } as any,
      rules,
      NOW
    );
    const matching = merged.experience!.filter((e) => /backend\s+engineer/i.test(e.role) && /freshworks/i.test(e.company));
    expect(matching).toHaveLength(1);
    expect(matching[0].bullets).toEqual(["Led the migration."]);
  });

  it("(c) a model answer with no experience leaves the rules' set untouched", () => {
    const rules = parseResumeProfileRules(FOUR_ROLES, NOW);
    const merged = mergeAiProfile({ skills: ["Rust"] } as any, rules, NOW);
    expect(merged.experience?.length).toBe(rules.experience?.length);
    expect(rolesOf(merged).sort()).toEqual(rolesOf(rules).sort());
  });

  it("(d) a model answer with experience and no rules entries is taken as it is", () => {
    const empty = { ...EMPTY_RESUME_PROFILE };
    const merged = mergeAiProfile(
      { experience: [{ role: "Data Engineer", company: "Acme", startDate: "Jan 2022", endDate: "Present", bullets: ["Airflow."] }] } as any,
      empty,
      NOW
    );
    expect(rolesOf(merged)).toEqual(["Data Engineer"]);
    expect(merged.experience?.[0].bullets).toEqual(["Airflow."]);
  });

  it("(e) a model that found MORE roles than the rules still wins on completeness", () => {
    // Fuller evidence, not "prefer the rules": the union keeps the rules' roles AND adds the model's extra ones.
    const rules = parseResumeProfileRules(FOUR_ROLES, NOW);
    const merged = mergeAiProfile(
      {
        experience: [
          { role: "Advisor", company: "Nudge", startDate: "Jan 2025", endDate: "Present", bullets: [] },
          { role: "Mentor", company: "Scaler", startDate: "Feb 2025", endDate: "Present", bullets: [] },
        ],
      } as any,
      rules,
      NOW
    );
    expect(merged.experience?.length).toBe(6);
    expect(rolesOf(merged)).toEqual(expect.arrayContaining(["Advisor", "Mentor", "Principal Engineer", "Intern"]));
  });

  it("(f) a model entry with unparseable dates does not zero the years", () => {
    const rules = parseResumeProfileRules(FOUR_ROLES, NOW);
    const merged = mergeAiProfile(
      { experience: [{ role: "Backend Engineer", company: "Freshworks", startDate: "sometime", endDate: "", bullets: [] }] } as any,
      rules,
      NOW
    );
    expect(merged.yearsOfExperience).toBeGreaterThan(9);
  });
});
