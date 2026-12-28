/**
 * SPEC 26, years half (29 Dec 2026): the years figure comes from the UNION of both sides' date ranges.
 *
 * The defect: `mergeAiProfile` set `yearsOfExperience: aiYears ?? rules.yearsOfExperience`, and `aiYears` is computed
 * from the model's own entries only. So whenever the model returned anything at all, its figure replaced the rules'
 * outright - a resume the rules read as 9.5 years became 2 because the model answered with one thin role. Years feed the
 * scorer, so that was every reader's match quality, silently.
 */
import { describe, expect, it } from "vitest";
import { EMPTY_RESUME_PROFILE, mergeAiProfile, parseResumeProfileRules } from "../resumeProfile";

/** A resume the rules path reads as roughly nine and a half years of work. */
const LONG_RESUME = [
  "Priya Nair",
  "Experience",
  "Senior Backend Engineer | Razorpay | Jan 2019 - Present",
  "Backend Engineer | Freshworks | Jun 2015 - Dec 2018",
  "Skills",
  "TypeScript, PostgreSQL",
].join("\n");

describe("SPEC 26 years: the fuller figure wins", () => {
  it("(a) the rules' 9.5 years is not replaced by the model's two-year answer", () => {
    const rules = parseResumeProfileRules(LONG_RESUME, new Date("2026-12-29T00:00:00Z"));
    expect(rules.yearsOfExperience).toBeGreaterThan(9);

    const merged = mergeAiProfile(
      { experience: [{ role: "Backend Engineer", company: "Razorpay", startDate: "Jan 2024", endDate: "Present", bullets: [] }] } as any,
      rules,
      new Date("2026-12-29T00:00:00Z")
    );
    // Two years of model entries cannot erase nine and a half years of evidence.
    expect(merged.yearsOfExperience).toBeGreaterThan(9);
  });

  it("(b) a model entry whose dates cannot be read does not zero the years", () => {
    const rules = parseResumeProfileRules(LONG_RESUME, new Date("2026-12-29T00:00:00Z"));
    const merged = mergeAiProfile(
      { experience: [{ role: "Backend Engineer", company: "Razorpay", startDate: "sometime", endDate: "", bullets: [] }] } as any,
      rules,
      new Date("2026-12-29T00:00:00Z")
    );
    expect(merged.yearsOfExperience).toBeGreaterThan(9);
  });

  it("(d) a figure inflated above its own dates is corrected by the union, not preserved by a max", () => {
    // The direction the max guard got wrong: a rules figure of 12 years whose own entries cover two, and a model set
    // covering one more. The dates support three years; both sides claim more, so a max would report 12 and the union
    // would be the only thing that pulls it back. The card protects an understated reader - it must not bless an
    // overstated one on the way.
    const rules = {
      ...EMPTY_RESUME_PROFILE,
      yearsOfExperience: 12,
      experience: [
        { role: "Backend Engineer", company: "Acme", startDate: "Jan 2020", endDate: "Dec 2021", bullets: [] as string[] },
      ],
    };
    const merged = mergeAiProfile(
      { experience: [{ role: "Backend Engineer", company: "Other", startDate: "Jan 2022", endDate: "Dec 2022", bullets: [] }] } as any,
      rules,
      new Date("2026-12-29T00:00:00Z")
    );
    expect(merged.yearsOfExperience).toBe(3);
  });

  it("(c) two entries covering the same period count once, not twice", () => {
    // The rules' profile here covers exactly the same two years the model's entry does. Union totals the period once;
    // summing the two sides' figures would report four years for two years of work.
    const rules = parseResumeProfileRules(
      ["Priya Nair", "Experience", "Backend Engineer | Acme | Jan 2020 - Dec 2021", "Skills", "Go"].join("\n"),
      new Date("2026-12-29T00:00:00Z")
    );
    expect(rules.yearsOfExperience).toBe(2);
    const merged = mergeAiProfile(
      { experience: [{ role: "Backend Engineer", company: "Acme", startDate: "Jan 2020", endDate: "Dec 2021", bullets: [] }] } as any,
      rules,
      new Date("2026-12-29T00:00:00Z")
    );
    expect(merged.yearsOfExperience).toBe(2);
  });
});
