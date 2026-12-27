import { describe, expect, it } from "vitest";
import {
  buildCareerOpsCoverLetterPrompt,
  buildCareerOpsCvTailorPrompt,
  CAREER_OPS_ATS_RULES,
  lintCandidateProfileForAts,
} from "../resume/careerOps";
import type { CandidateProfile } from "../resume/types";

function profile(over: Partial<CandidateProfile> = {}): CandidateProfile {
  return {
    name: "Ana Rao",
    email: "ana@example.com",
    phone: "",
    headline: "Backend Engineer",
    summary: "Backend engineer with six years of API work.",
    skills: ["Go", "Postgres"],
    experience: [
      { id: "e1", company: "Acme", role: "Engineer", startDate: "2020", endDate: "2024", bullets: ["Built the billing API", "Reduced latency 40%"] },
    ],
    education: [{ id: "d1", degree: "BTech", institution: "IIT", year: "2019" }],
    certifications: [],
    updatedAt: "2026-01-01",
    ...over,
  };
}

const status = (r: ReturnType<typeof lintCandidateProfileForAts>, id: string) => r.checks.find((c) => c.ruleId === id)?.status;

describe("cov: resume/careerOps lintCandidateProfileForAts", () => {
  it("passes a complete profile with score >= 85", () => {
    const r = lintCandidateProfileForAts(profile(), 85);
    expect(r.passed).toBe(true);
    expect(r.score).toBe(85);
    expect(r.checks.map((c) => c.ruleId)).toEqual(["contact_clarity", "standard_headers", "bullet_structure", "ats_score_target"]);
    expect(r.checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("fails overall below 85 and warns on the score check", () => {
    const r = lintCandidateProfileForAts(profile(), 84.9);
    expect(r.passed).toBe(false);
    expect(status(r, "ats_score_target")).toBe("warn");
  });

  it("warns on contact when name is the placeholder or no email/phone exists", () => {
    expect(status(lintCandidateProfileForAts(profile({ name: "Candidate" }), 90), "contact_clarity")).toBe("warn");
    expect(status(lintCandidateProfileForAts(profile({ email: "", phone: "" }), 90), "contact_clarity")).toBe("warn");
    expect(status(lintCandidateProfileForAts(profile({ email: "", phone: "123" }), 90), "contact_clarity")).toBe("pass");
  });

  it("requires a summary longer than 20 characters, skills, and experience or education", () => {
    expect(status(lintCandidateProfileForAts(profile({ summary: "x".repeat(20) }), 90), "standard_headers")).toBe("warn");
    expect(status(lintCandidateProfileForAts(profile({ summary: "x".repeat(21) }), 90), "standard_headers")).toBe("pass");
    expect(status(lintCandidateProfileForAts(profile({ skills: [] }), 90), "standard_headers")).toBe("warn");
    expect(status(lintCandidateProfileForAts(profile({ experience: [] }), 90), "standard_headers")).toBe("pass");
    expect(status(lintCandidateProfileForAts(profile({ experience: [], education: [] }), 90), "standard_headers")).toBe("warn");
  });

  it("uses a 70% action-verb threshold and passes when there are no bullets", () => {
    const exp = (bullets: string[]) => [{ id: "e", company: "C", role: "R", startDate: "", endDate: "", bullets }];
    const seven = [...Array(7).fill("Built x"), ...Array(3).fill("was on a team")];
    const six = [...Array(6).fill("built x"), ...Array(4).fill("helped")];
    const r7 = lintCandidateProfileForAts(profile({ experience: exp(seven) }), 90);
    expect(status(r7, "bullet_structure")).toBe("pass");
    expect(r7.checks[2].detail).toBe("7/10 bullets start with action verbs");
    expect(status(lintCandidateProfileForAts(profile({ experience: exp(six) }), 90), "bullet_structure")).toBe("warn");
    const none = lintCandidateProfileForAts(profile({ experience: [] }), 90);
    expect(status(none, "bullet_structure")).toBe("pass");
    expect(none.checks[2].detail).toBe("No experience bullets to check");
  });

  it("PINNED: a whitespace-only name counts as a real name", () => {
    expect(status(lintCandidateProfileForAts(profile({ name: "   " }), 90), "contact_clarity")).toBe("pass");
  });

  it("PINNED: `passed` depends only on the score; warnings never fail it", () => {
    const r = lintCandidateProfileForAts(profile({ name: "Candidate", email: "", skills: [], experience: [], education: [] }), 95);
    expect(r.checks.filter((c) => c.status === "warn").length).toBe(2);
    expect(r.passed).toBe(true);
  });

  it("rule catalogue ids are unique", () => {
    const ids = CAREER_OPS_ATS_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("cov: resume/careerOps prompt builders", () => {
  it("CV tailor prompt includes verified data and defaults for missing optional fields", () => {
    const p = buildCareerOpsCvTailorPrompt({
      candidate: profile({ headline: "", certifications: [] }),
      job: { title: "SRE", company: "Globex" },
    });
    expect(p).toContain("Title: SRE\nCompany: Globex\nLocation: Remote");
    expect(p).toContain("Job Description:\nSRE at Globex");
    expect(p).toContain("Headline: Software Engineer");
    expect(p).toContain("Verified Certifications: None");
    expect(p).toContain("• Engineer at Acme (2020 - 2024):\n  Built the billing API\n  Reduced latency 40%");
    expect(p).toContain("keywords: Role-specific technologies.");
    expect(p).toBe(p.trim());
  });

  it("CV tailor prompt caps missing keywords at 8", () => {
    const kw = Array.from({ length: 10 }, (_, i) => `k${i}`);
    const p = buildCareerOpsCvTailorPrompt({ candidate: profile(), job: { title: "T", company: "C" }, missingKeywords: kw });
    expect(p).toContain("k0, k1, k2, k3, k4, k5, k6, k7.");
    expect(p).not.toContain("k8");
  });

  it("CV tailor prompt tolerates empty arrays", () => {
    const p = buildCareerOpsCvTailorPrompt({
      candidate: profile({ skills: [], experience: [], education: [] }),
      job: { title: "T", company: "C", description: "JD", location: "Pune" },
    });
    expect(p).toContain("Verified Skills: \n");
    expect(p).toContain("Location: Pune");
  });

  it("cover letter prompt truncates the JD at 1200 chars and caps skills and experience", () => {
    const p = buildCareerOpsCoverLetterPrompt({
      candidate: profile({
        skills: Array.from({ length: 12 }, (_, i) => `s${i}`),
        experience: ["A", "B", "C"].map((c) => ({ id: c, company: c, role: "R", startDate: "", endDate: "", bullets: [] })),
      }),
      job: { title: "T", company: "C", description: "x".repeat(1300) + "TAIL" },
    });
    expect(p).toContain("x".repeat(1200) + "\n");
    expect(p).not.toContain("TAIL");
    expect(p).toContain("- Skills: s0, s1, s2, s3, s4, s5, s6, s7, s8, s9\n");
    expect(p).toContain("- Recent Experience: R at A; R at B\n");
  });

  it("cover letter prompt falls back when there is no description or experience", () => {
    const p = buildCareerOpsCoverLetterPrompt({ candidate: profile({ experience: [] }), job: { title: "T", company: "C" } });
    expect(p).toContain("Job Description Focus:\nT at C");
    expect(p).toContain("Recent Experience: Technical Projects & Academic Rigor");
  });
});
