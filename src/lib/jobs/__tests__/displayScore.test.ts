import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/onboarding/resumeParse", () => ({ loadResumeProfileForRanking: vi.fn(async () => SAMPLE) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledServer: () => true }));
import { loadDisplayScoreAnswers, sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";
import { scoreJobRecommendation, unstatedSidesFor } from "../recommendations";
import { MATCH_SCORE_FLOOR, ZERO_MATCH_DISPLAY, remapMatchScore } from "@/lib/matcher/scoring";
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

describe("no card prints a zero", () => {
  // Owner, 14 Dec, on a live feed with zeros on it: "zero to nhi rakhna he 30 40 hi dedo" and "Jobright ka match nhi
  // ho rha to thodi na wo zero deta he". The floor lives in the display curve, not in a wrapper, so every surface that
  // prints a score - feed, detail, Top Ten, the card path, the order map - gets it from one place.
  const answers = { roles: ["Frontend Engineer"], resumeProfile: { jobTitles: ["Senior Frontend Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: 4 } } as any;
  const nothingInCommon = { ...row, title: "Warehouse Operative", category: "logistics", skills: [], description: "" };

  it("a row that shares nothing with the resume displays the zero floor, not 0", () => {
    const raw = scoreJobRecommendation(nothingInCommon as any, answers).score;
    expect(raw).toBe(0);
    expect(sharedDisplayScore(nothingInCommon as any, answers)).toBe(ZERO_MATCH_DISPLAY);
  });

  it("keeps the order: the zero floor reads lower than the smallest positive score", () => {
    // 35 < 50, so a job that matches nothing still reads below a job that matches a little. Flooring upward past the
    // curve's own floor would be the inversion; this is not that.
    expect(ZERO_MATCH_DISPLAY).toBeLessThan(MATCH_SCORE_FLOOR);
    expect(remapMatchScore(0.1)).toBeGreaterThan(ZERO_MATCH_DISPLAY);
  });

  it("still returns null when there is nothing to score with, so the floor never invents a number", () => {
    expect(sharedDisplayScore(nothingInCommon as any, null)).toBeNull();
  });
});

describe("an unstated part says which side was silent", () => {
  // Owner, 14 Dec: a tile that says only "not stated" makes the reader work out whose side is missing. The scorer
  // knows, so it records it. These rows differ only in which side is silent, and the answer must follow the data.
  // The resume has to state a level of its own, or the seniority part is the resume's silence, not the job's.
  const answers = { roles: ["Frontend Engineer"], resumeProfile: { jobTitles: ["Senior Frontend Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: 4 } } as any;

  it("a job that states no level blames the job", () => {
    const noLevel = { ...row, title: "Frontend Engineer", experience: null, seniority: null, description: "React TypeScript" };
    const b = sharedDisplayBreakdown(noLevel, answers)!;
    expect(b.seniority).toBeNull();
    expect(b.unstated?.seniority).toBe("job");
    // Owner, 15 Dec: a posting that lists no years is no longer a dash, so there is no silence to attribute - the tile
    // reads the floor of the band and the caption says the posting listed no years.
    expect(b.unstated?.experience).toBeUndefined();
    expect(b.experience).toBe(10);
  });

  it("a resume that states no years blames the resume", () => {
    const noYears = { roles: ["Frontend Engineer"], resumeProfile: { jobTitles: ["Frontend Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: null } } as any;
    const b = sharedDisplayBreakdown({ ...row, title: "Senior Frontend Engineer", experience: "6+ yrs", seniority: "senior" }, noYears)!;
    expect(b.experience).toBeNull();
    expect(b.unstated?.experience).toBe("resume");
  });

  it("leaves the field off entirely when every part is stated", () => {
    // The row states its years ("6+ yrs"). Until 14 Dec this fixture carried experience: "senior", which is a level, not
    // a number of years: the experience part reads the requirement the years chip draws, so a row whose only years-shaped
    // fact is the word "senior" now has nothing to compare and is unstated. The fixture was stating a requirement in a
    // field that does not carry one, which is exactly the disagreement between the chip and the tile this change removes.
    const b = sharedDisplayBreakdown({ ...row, title: "Senior Frontend Engineer", experience: "6+ yrs", seniority: "senior" }, answers)!;
    expect(b.experience).not.toBeNull();
    expect(b.seniority).not.toBeNull();
    expect("unstated" in b).toBe(false);
  });
});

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
    // The side of an unstated part rides along with it (owner, 14 Dec), so the object is the parts plus that record.
    // Everything else about it is unchanged: a stated part is still a whole % of its own maximum, an unstated one null.
    expect(sharedDisplayBreakdown(row as any, a, true, now)).toEqual({
      // How much each part counts, so the panel can state it instead of leaving the reader to add the tiles up.
      weights: { skills: 56, experience: 14, seniority: 14, industry: 15 },
      skills: b.stated.skills ? pct(b.skillsScore, 35) : null,
      experience: b.stated.experience ? pct(b.experienceScore, 30) : null,
      seniority: b.stated.seniority ? pct(b.seniorityScore, 20) : null,
      industry: b.stated.industry ? pct(b.industryScore, 15) : null,
      recency: pct(b.recencyScore, 5),
      ...(Object.keys(unstatedSidesFor(b)).length > 0 ? { unstated: unstatedSidesFor(b) } : {}),
    });
  });

  it("gives a Free reader the same number as a Pro reader (owner, 15 Dec: the paywall is the skills list, not the arithmetic)", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const rich = { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes"], salary_min: 100000, salary_max: 200000, salary_text: "$100k - $200k", currency: "USD" };
    expect(sharedDisplayScore(rich as any, a, false, now)).toBe(sharedDisplayScore(rich as any, a, true, now));
    // And the skills comparison still reaches the number, which is what stops a Free feed printing one value: two postings
    // that differ only in which skills they list must not score the same.
    const matched = { ...rich, skills: ["React", "TypeScript"] };
    const foreign = { ...rich, skills: ["Welding", "Forklift"] };
    expect(sharedDisplayScore(matched as any, a, false, now)).not.toBe(sharedDisplayScore(foreign as any, a, false, now));
  });

  it("returns null without saved answers, and null without a parsed resume", async () => {
    expect(sharedDisplayBreakdown(row as any, null)).toBeNull();
    vi.mocked(loadResumeProfileForRanking).mockResolvedValueOnce(null as any);
    const noResume = await loadDisplayScoreAnswers(db(prefs), "user");
    expect(sharedDisplayBreakdown(row as any, noResume)).toBeNull();
  });

  it("strips description, skills and salary for non-paid viewers, and says the part was hidden rather than unstated", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const rich = { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes"], salary_min: 100000, salary_max: 200000, salary_text: "$100k - $200k", currency: "USD" };
    const stripped = { ...rich, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
    const free = sharedDisplayBreakdown(rich as any, a, false, now)!;
    const absent = sharedDisplayBreakdown(stripped as any, a, true, now)!;
    // The numbers still match a row that never carried those fields: the Free lane scores exactly what it can see.
    const { unstated: freeSide, ...freeParts } = free;
    const { unstated: absentSide, ...absentParts } = absent;
    expect(freeParts).toEqual(absentParts);
    // The reason does not match, and must not (owner, 15 Dec): the posting may well list skills, the plan is what hid them.
    // Telling a Free reader "posting doesn't list this" about a posting that does is a false statement about the job.
    expect(freeSide?.skills).toBe("plan");
    expect(absentSide?.skills).toBe("job");
  });
});
