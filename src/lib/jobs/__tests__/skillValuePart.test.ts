import { describe, expect, it } from "vitest";
import { skillValuePart } from "../skillKey";
import { computeFitDiagnostics, toFitInput } from "@/lib/matcher/scoring";
import { profileFromCandidateRow } from "@/lib/onboarding/resumeProfile";
import { buildRelevancePrefilter, isRelevantToProfile, rankJobsByRecommendation, scoreJobRecommendation } from "../recommendations";
import { extractTitleTerms } from "../titleTerms";

/**
 * Owner report 16 Dec: a resume can carry its skills under its own headings, and the parser keeps the line as written.
 * Matching compared the whole string, so "Frameworks & Libraries: React" never matched a posting that says React.
 * The value part is what matching reads; the stored string is untouched, and the field classifier still reads it.
 */
describe("skillValuePart", () => {
  it("reduces a labelled item to its value", () => {
    expect(skillValuePart("Frameworks & Libraries: React")).toBe("React");
    expect(skillValuePart("Tooling & DevOps: Git/GitHub")).toBe("Git/GitHub");
    expect(skillValuePart("Languages: Java")).toBe("Java");
    expect(skillValuePart("Technical Skills: Languages: Java")).toBe("Java");
  });

  it("leaves an unlabelled skill alone, including one with a real colon-free name", () => {
    expect(skillValuePart("React")).toBe("React");
    expect(skillValuePart("Node.js")).toBe("Node.js");
    expect(skillValuePart("CI/CD")).toBe("CI/CD");
    expect(skillValuePart("")).toBe("");
    expect(skillValuePart(null)).toBe("");
    expect(skillValuePart(42)).toBe("");
  });

  it("does not treat a long sentence before a colon as a label", () => {
    const long = "Built and shipped a design system used across six product teams: React";
    expect(skillValuePart(long)).toBe(long);
  });
});

describe("a labelled skill matches the posting", () => {
  const job = {
    id: "j1",
    title: "Senior Software Engineer",
    description: "We build with React, TypeScript and Node.js every day.",
    skills: [] as string[],
    category: "engineering",
  } as any;
  const answers = (skills: string[]) => ({
    roles: ["Software Engineer"],
    resumeProfile: { jobTitles: ["Software Engineer"], skills, preferredRoles: [], yearsOfExperience: 3 },
  }) as any;

  it("React inside a labelled item counts as React", () => {
    const plain = scoreJobRecommendation(job, answers(["React"]), 0);
    const labelled = scoreJobRecommendation(job, answers(["Frameworks & Libraries: React"]), 0);
    expect(labelled.breakdown.skillsScore).toBe(plain.breakdown.skillsScore);
    expect(labelled.score).toBe(plain.score);
  });
});

/**
 * Row 62, 20 Dec 2026, the browser half. matchedSkills only exists on the fit path (computeFitDiagnostics), which is
 * the number the Radar globe and the detail's fallback print. It tokenised the candidate's skill line as written, so
 * "Frameworks & Libraries: React" matched nothing while the server matched React - the same candidate, two answers,
 * one label. Measured on this posting before the fix: plain React 11.67, labelled React 5.00, Vue 5.00.
 */
describe("row 62: the fit path reads the same value part as the server", () => {
  const desc =
    "We build with React, TypeScript and Node.js every day. You will ship product features end to end with a small " +
    "team and own the frontend architecture of the platform we sell to enterprises worldwide.";
  const job = {
    id: "j1", title: "Senior Software Engineer", company: "Acme", location: "Remote", remote: true,
    remoteScope: "worldwide", category: "engineering", skills: [] as string[], description: desc, salary_text: "",
  } as any;
  const cand = (skills: string[]) =>
    ({
      name: "A", email: "", phone: "", headline: "Engineer", summary: "", skills, experience: [], education: [],
      certifications: [], confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
    }) as any;
  const fit = (skills: string[]) => computeFitDiagnostics(cand(skills), toFitInput(job));

  it("a labelled React is React, and costs nothing", () => {
    const plain = fit(["React"]);
    const labelled = fit(["Frameworks & Libraries: React"]);
    expect(plain.matchedSkills).toContain("React");
    expect(labelled.matchedSkills).toContain("React");
    expect(labelled.score).toBe(plain.score);
  });

  it("negative control: a labelled skill the posting never mentions matches nothing and scores lower", () => {
    const plain = fit(["React"]);
    const vue = fit(["Frameworks & Libraries: Vue"]);
    expect(vue.matchedSkills).not.toContain("React");
    expect(vue.score).toBeLessThan(plain.score);
  });
});

/**
 * Row 62, 27 Dec 2026: the score read the value, and the choice of jobs did not. The relevance gate, the SQL pool behind
 * it and the title terms of Top 10 compared the stored line, so a skill under a heading admitted no job. The read of a
 * stored resume removes the headings it knows; these two are not on its list.
 */
describe("row 62: a resume that stores two skills under headings gets the jobs that ask for them", () => {
  const HEADED = ["Tooling & DevOps: Kubernetes", "Data & Streaming: Kafka"];
  const BARE = ["Kubernetes", "Kafka"];
  const answers = (skills: string[]) => ({ experienceLevel: "mid", resumeProfile: profileFromCandidateRow({ skills }) }) as any;
  const JOBS = [
    { id: "1", title: "Kubernetes Specialist", category: "", skills: ["Kubernetes", "Kafka", "Terraform"] },
    { id: "2", title: "Kafka Specialist", category: "", skills: ["Kafka"] },
    { id: "3", title: "Pottery Specialist", category: "", skills: ["Glazing"] },
  ] as any[];
  const feed = (skills: string[]) => rankJobsByRecommendation(JOBS, answers(skills), 0).map((j) => [j.id, j.matchScore]);

  it("the stored text keeps its heading, which is what the reader sees", () => {
    expect(answers(HEADED).resumeProfile.skills).toEqual(HEADED);
  });

  it("both headed skills admit their job, with the score of the bare skill", () => {
    expect(feed(HEADED).map(([id]) => id)).toEqual(["1", "2"]);
    expect(feed(HEADED)).toEqual(feed(BARE));
  });

  it("a bare skill still matches, and a skill nobody asks for still admits nothing", () => {
    expect(isRelevantToProfile(JOBS[0], answers(["Kubernetes"]))).toBe(true);
    expect(isRelevantToProfile(JOBS[2], answers(HEADED))).toBe(false);
    expect(feed(["Tooling & DevOps: Ansible"])).toEqual([]);
  });

  it("the SQL pool and the Top 10 title terms ask for the skill and not for the heading", () => {
    expect(buildRelevancePrefilter(answers(HEADED))!.terms).toEqual(["kubernetes", "kafka"]);
    expect(extractTitleTerms([], HEADED)).toEqual(BARE);
  });

  it("the browser's fallback score counts a headed skill that only the job's title names", () => {
    const score = (skill: string) => computeFitDiagnostics({ name: "A", headline: "", skills: [skill], experience: [], education: [] } as any, { id: "3", title: "Glazing Specialist" } as any).breakdown.skillScore;
    expect(score("Craft & Studio: Glazing")).toBe(score("Glazing"));
    expect(score("Glazing")).toBeGreaterThan(score("Craft & Studio: Weaving"));
  });
});
