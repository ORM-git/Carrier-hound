// Row 34, live 20 Dec: a resume with no location line anywhere in it was parsed with
// Location / Timezone = "Python, SQL" - the skills line. The rules path has checked the shape since 11 Dec
// (`placeName`), but the model's answer was taken as-is in `mergeAiProfile`, so a model that reads the skills
// line as a place wrote it straight into the profile, where it feeds location scoring and the city filter.
// These cells pin the model's answer to the same check, and the rules path from both sides.
import { describe, expect, it } from "vitest";
import { mergeAiProfile, parseResumeProfileRules, placeName } from "@/lib/onboarding/resumeProfile";

const NOW = new Date("2026-12-20T00:00:00Z");

// The shape of the resume the verification lane uploaded: no place named anywhere in it.
const NO_PLACE = [
  "RAVI KUMAR",
  "ravi.kumar@example.invalid",
  "+91 98765 43210",
  "TECHNICAL SKILLS",
  "Python, SQL, AWS, Docker",
  "Frameworks & Libraries: React, FastAPI",
  "LANGUAGES",
  "English, Hindi, Marathi",
  "EXPERIENCE",
  "Software Engineer, Acme Systems, 2022 - Present",
  "EDUCATION",
  "B.Tech, Computer Science, 2021",
].join("\n");

const WITH_CITY = [
  "RAVI KUMAR",
  "ravi.kumar@example.invalid",
  "Bengaluru, Karnataka, India",
  "+91 98765 43210",
  "TECHNICAL SKILLS",
  "Python, SQL, AWS, Docker",
].join("\n");

describe("a location is only stored when the resume names a place", () => {
  it("leaves the location empty when the resume names no place", () => {
    const rules = parseResumeProfileRules(NO_PLACE, NOW);
    expect(rules.location).toBeNull();
  });

  it("still reads a real city out of a multi-line contact block", () => {
    const rules = parseResumeProfileRules(WITH_CITY, NOW);
    expect(rules.location).toBe("Bengaluru, Karnataka, India");
  });

  it("does not take a skills line sitting under a heading as the location", () => {
    expect(placeName("Python, SQL")).toBeNull();
    expect(placeName("English, Hindi")).toBeNull();
    expect(placeName("Bengaluru, Karnataka")).toBe("Bengaluru, Karnataka");
  });

  it("drops a model answer that names no place, keeping the rules' own answer", () => {
    const rules = parseResumeProfileRules(NO_PLACE, NOW);
    const merged = mergeAiProfile({ location: "Python, SQL" } as any, rules, NOW);
    expect(merged.location).toBeNull();
  });

  it("keeps a model answer that does name a place", () => {
    const rules = parseResumeProfileRules(NO_PLACE, NOW);
    const merged = mergeAiProfile({ location: "Pune, India" } as any, rules, NOW);
    expect(merged.location).toBe("Pune, India");
  });

  it("prefers the rules' place over nothing when the model's answer is unusable", () => {
    const rules = parseResumeProfileRules(WITH_CITY, NOW);
    const merged = mergeAiProfile({ location: "Python, SQL" } as any, rules, NOW);
    expect(merged.location).toBe("Bengaluru, Karnataka, India");
  });
});
