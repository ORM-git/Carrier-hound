import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/onboarding/resumeParse", () => ({ loadResumeProfileForRanking: vi.fn(async () => SAMPLE) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledServer: () => true }));
import { loadDisplayScoreAnswers, sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";
import { scoreJobRecommendation } from "../recommendations";
import { remapMatchScore } from "@/lib/matcher/scoring";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";

const SAMPLE = {
  jobTitles: ["Frontend Engineer"],
  preferredRoles: ["Frontend Engineer"],
  skills: ["React", "TypeScript", "JavaScript"],
  yearsOfExperience: 4,
  education: [],
  location: null,
};

const row = { id: "51dbea38-a70d-4de8-a940-f18f0eca6ed7", title: "Frontend Engineer", remote: true, remote_scope: "worldwide", job_type: "full-time", country_code: "US", location: "Remote", category: "engineering", description: "React TypeScript applications", skills: ["React", "TypeScript"], posted_at: "2026-11-01" };
const prefs = { roles: ["Frontend Engineer"], experience_level: "mid", remote_preference: "remote", locations: ["United States"], employment_types: ["full-time"] };
function db(data: any, error: any = null) { const eq = vi.fn(() => ({ maybeSingle: async () => ({ data, error }) })); return { from: vi.fn(() => ({ select: () => ({ eq }) })), eq }; }

describe("one display score across feed/detail/reload", () => {
  it("loads only the authenticated user saved profile and computes the identical server score on all routes", async () => {
    const store = db(prefs);
    const answers = await loadDisplayScoreAnswers(store, "user-a");
    expect(store.eq).toHaveBeenCalledWith("user_id", "user-a");
    const feed = sharedDisplayScore(row, answers);
    const detail = sharedDisplayScore({ ...row }, await loadDisplayScoreAnswers(store, "user-a"));
    const reload = sharedDisplayScore(JSON.parse(JSON.stringify(row)), await loadDisplayScoreAnswers(store, "user-a"));
    expect(feed).toBe(remapMatchScore(scoreJobRecommendation(row, answers!).score));
    expect([feed, detail, reload]).toEqual([feed, feed, feed]);
  });

  it("does not invent a guest score, and a reader with no preferences and no resume has none", async () => {
    const store = db(null);
    expect(await loadDisplayScoreAnswers(store, null)).toBeNull();
    expect(store.from).not.toHaveBeenCalled();
    expect(await loadDisplayScoreAnswers(db(prefs, { message: "offline" }), "user")).toBeNull();
    expect(sharedDisplayScore(row, null)).toBeNull();
    // No preferences row and no parsed resume: nothing to score with.
    vi.mocked(loadResumeProfileForRanking).mockResolvedValueOnce(null as any);
    expect(await loadDisplayScoreAnswers(db(null), "user")).toBeNull();
    // A parsed resume on its own IS enough now - it is the score - even with no saved preferences.
    expect(await loadDisplayScoreAnswers(db(null), "user")).not.toBeNull();
  });

  it("a preference change alone no longer moves the number; a resume change does", async () => {
    // Owner, 14 Dec (second shape): the score is the resume against the job, so the saved preferences are out of it.
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const sameResumeOtherPrefs = await loadDisplayScoreAnswers(db({ ...prefs, roles: ["Finance Manager"], remote_preference: "onsite" }), "user");
    expect(sharedDisplayScore(row, sameResumeOtherPrefs)).toBe(sharedDisplayScore(row, a));

    const other = { ...SAMPLE, skills: ["Figma", "User Research"], jobTitles: ["Product Designer"], preferredRoles: ["Product Designer"] };
    vi.mocked(loadResumeProfileForRanking).mockResolvedValueOnce(other as any);
    const b = await loadDisplayScoreAnswers(db(prefs), "user");
    expect(sharedDisplayScore(row, b)).not.toBe(sharedDisplayScore(row, a));
  });
});

describe("sharedDisplayBreakdown: the four resume parts (owner, 14 Dec)", () => {
  it("returns each part as a whole % of its own maximum, and null for a part the job does not state", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const b = scoreJobRecommendation(row as any, a!, now).breakdown;
    const pct = (p: number | undefined, m: number) => Math.max(0, Math.min(100, Math.round(((p ?? 0) / m) * 100)));
    expect(sharedDisplayBreakdown(row as any, a, true, now)).toEqual({
      skills: b.stated.skills ? pct(b.skillsScore, 35) : null,
      experience: b.stated.experience ? pct(b.experienceScore, 30) : null,
      seniority: b.stated.seniority ? pct(b.seniorityScore, 20) : null,
      industry: b.stated.industry ? pct(b.industryScore, 15) : null,
      recency: pct(b.recencyScore, 5),
    });
  });

  it("returns null without saved answers, and null without a parsed resume", async () => {
    expect(sharedDisplayBreakdown(row as any, null)).toBeNull();
    vi.mocked(loadResumeProfileForRanking).mockResolvedValueOnce(null as any);
    const noResume = await loadDisplayScoreAnswers(db(prefs), "user");
    expect(sharedDisplayBreakdown(row as any, noResume)).toBeNull();
  });

  it("strips description, skills and salary for non-paid viewers (same parts as if those fields were absent)", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const rich = { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes"], salary_min: 100000, salary_max: 200000, salary_text: "$100k - $200k", currency: "USD" };
    const stripped = { ...rich, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
    expect(sharedDisplayBreakdown(rich as any, a, false, now)).toEqual(sharedDisplayBreakdown(stripped as any, a, true, now));
  });
});
