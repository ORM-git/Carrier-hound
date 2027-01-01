// The scoring input now accepts the years a posting states, so the figure survives a row that no longer carries its
// description. Owner-facing reason (16 Dec): the feed's pool is about to stop carrying description text, and the
// experience component read the years out of that text - blanking it moved the score on 3.4% to 17.4% of real rows,
// upward for a senior reader and downward for a graduate.
//
// The control is the point of this file: dropping the description WITHOUT the carried figure has to move the score,
// or the equivalence below proves nothing.
import { describe, it, expect, vi } from "vitest";
import { computeFitDiagnostics, toFitInput } from "@/lib/matcher/scoring";

// The clock is frozen for this file (1 Jan 2027). `scoring.ts` reads `new Date().getFullYear()` for the
// years-of-experience component, so on the wall clock these scores change when the calendar year rolls and the two
// assertions that expect them to differ collapse into each other - which is what went red at 00:00Z on 2027-01-01 on
// every branch. A frozen clock makes the equivalence a property of the code rather than of the day it runs.
// Installed at module scope, not in a hook: `fromText` below is computed when this file is imported, so a clock
// frozen inside beforeEach would leave that constant on the real date and every comparison against it wrong.
vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") });

const candidate: any = {
  name: "T",
  email: "",
  phone: "",
  location: "Remote",
  headline: "Backend Engineer",
  summary: "Engineer",
  skills: ["Python", "React", "SQL"],
  experience: [
    { id: "1", company: "X", role: "Backend Engineer", startDate: "2019", endDate: "Present", bullets: ["a"], needsReview: false },
  ],
  education: [],
  certifications: [],
  rawText: "x",
  confirmedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// A description that states the years and nothing else, so the only thing that can move between the cases below is
// the experience component: no skills to match, no seniority words in the body.
const STATES_EIGHT_YEARS = "This role requires 8+ years of experience.";

const baseJob = {
  id: "j1",
  title: "Engineer",
  company: "Acme",
  location: "Remote",
  remote: true,
  category: "engineering",
  skills: ["Engineer"],
};

const scoreWith = (over: Record<string, unknown>) =>
  computeFitDiagnostics(candidate, { ...toFitInput({ ...baseJob, description: STATES_EIGHT_YEARS }), ...over } as any).score;

// The two readers the defect actually moved: a senior (the requirement vanished, so the score went up) and a graduate
// (the stated figure was what earned the points, so it went down). Same row, both profiles.
const senior: any = { ...candidate, headline: "Senior Backend Engineer", summary: "Ten years",
  experience: [{ id: "1", company: "X", role: "Engineer", startDate: "2014", endDate: "Present", bullets: ["a"], needsReview: false }] };
const graduate: any = { ...senior, headline: "Graduate Software Engineer", summary: "New grad", experience: [] };

describe("the years a posting states travel with the row", () => {
  const fromText = scoreWith({});

  it("carrying the figure scores the same as reading it out of the description, for a senior and for a graduate", () => {
    for (const profile of [senior, graduate]) {
      const text = computeFitDiagnostics(profile, toFitInput({ ...baseJob, description: STATES_EIGHT_YEARS }) as any);
      const carried = computeFitDiagnostics(profile, { ...toFitInput({ ...baseJob, description: "" }), requiredYearsMin: 8 } as any);
      expect(carried.score).toBe(text.score);
      expect(carried.matchedSkills).toEqual(text.matchedSkills);
    }
  });

  it("control: dropping the description WITHOUT the figure moves the score", () => {
    const dropped = scoreWith({ description: "", requiredYearsMin: undefined });
    expect(dropped).not.toBe(fromText);
  });

  it("null is 'nothing stored', not 'no years required', so it falls back to the text", () => {
    expect(scoreWith({ description: "", requiredYearsMin: null })).not.toBe(fromText);
    expect(scoreWith({ requiredYearsMin: null })).toBe(fromText);
  });

  it("the figure is read, not ignored: a smaller stated requirement scores higher for the same row", () => {
    const asksTwo = scoreWith({ description: "", requiredYearsMin: 2 });
    const asksTwelve = scoreWith({ description: "", requiredYearsMin: 12 });
    expect(asksTwo).toBeGreaterThan(asksTwelve);
  });

  it("a carried figure wins over a contradictory one in the text", () => {
    expect(scoreWith({ requiredYearsMin: 12 })).toBe(scoreWith({ description: "", requiredYearsMin: 12 }));
  });
});
