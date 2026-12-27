import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/onboarding/resumeParse", () => ({ loadResumeProfileForRanking: vi.fn(async () => SAMPLE) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledServer: () => true }));
import { loadDisplayScoreAnswers, sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";
import { scoreJobRecommendation, unstatedSidesFor } from "../recommendations";
import { MATCH_SCORE_FLOOR, ZERO_MATCH_DISPLAY, displaySumScore, remapMatchScore } from "@/lib/matcher/scoring";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";

const SAMPLE = {
  jobTitles: ["Frontend Engineer"],
  preferredRoles: ["Frontend Engineer"],
  skills: ["React", "TypeScript", "JavaScript"],
  yearsOfExperience: 4,
  education: [],
  location: null,
};

const row = { id: "51dbea38-a70d-4de8-a940-f18f0eca6ed7", title: "Frontend Engineer", remote: true, remote_scope: "worldwide", job_type: "full-time", country_code: "US", location: "Remote", category: "engineering", description: "React TypeScript applications", skills: ["React", "TypeScript", "Next.js"], posted_at: "2026-11-01" };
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
    expect(b.unstated?.experience).toBe("job");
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
    // Keeper, 20 Dec: the shared display pipeline is the boosted resume map, not the old preference band.
    // Owner, 21 Dec (option (a)): the number is the sum of the parts the card shows, with no display curve on it, so
    // every surface that prints a score prints displaySumScore of the raw total.
    expect(feed).toBe(displaySumScore(scoreJobRecommendation(row, answers!).score));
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

describe("the printed number is the sum of the parts (owner, 21 Dec, option (a))", () => {
  // The four rules that survive the change, one case each: never 0, never a decimal, capped at 99, and the display
  // minimum is a minimum rather than arithmetic.
  it("never prints below the minimum, never a decimal, and never above 99", () => {
    // The floor is universal (owner, 14 Dec "zero to nhi rakhna he 30 40 hi dedo" and 16 Dec "Nhi 35 rakho pro k liye"),
    // and it is stated wherever it does the work, so a genuine 16 prints 35 marked as a minimum rather than inverting the
    // order under a rejected row.
    expect(displaySumScore(0)).toBe(ZERO_MATCH_DISPLAY);
    expect(displaySumScore(0.4)).toBe(ZERO_MATCH_DISPLAY);
    expect(displaySumScore(12.6)).toBe(ZERO_MATCH_DISPLAY);
    expect(displaySumScore(34.9)).toBe(ZERO_MATCH_DISPLAY);
    expect(displaySumScore(35)).toBe(35);
    expect(displaySumScore(57.5)).toBe(58);
    expect(displaySumScore(99.4)).toBe(99);
    expect(displaySumScore(140)).toBe(99);
    for (const v of [0.4, 12.6, 34.9, 57.5, 99.4, 140]) expect(Number.isInteger(displaySumScore(v))).toBe(true);
  });

  it("marks the display minimum, so a floored card is never read as a sum", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const nothing = { ...row, title: "Warehouse Operative", category: "logistics", skills: [], description: "" };
    const shown = sharedDisplayScore(nothing as any, a);
    const b = sharedDisplayBreakdown(nothing as any, a)!;
    expect(shown).toBe(ZERO_MATCH_DISPLAY);
    expect(b.floorApplied).toBe(true);
    // The parts do not pretend to add up to 35: they are all zero, and the card says the information is limited.
    expect(Object.values(b.shares!).reduce((n, v) => n + v, 0)).toBe(0);
  });

  it("a scored row is not marked as floored, and its shares add up to its number", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    // Several shapes, because the sum is the point: the shares are rounded to whole points, and rounding each part on
    // its own leaves the bars a point away from the number on some rows and not others. One row would prove one case.
    const shapes = [
      row,
      { ...row, title: "Senior Frontend Engineer", experience: "6+ yrs", seniority: "senior", skills: ["React", "TypeScript"], description: "React TypeScript senior frontend" },
      { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes"], salary_min: 100000, salary_max: 200000, salary_text: "$100k - $200k", currency: "USD" },
      { ...row, skills: ["React"], description: "" },
    ];
    for (const shape of shapes) {
      const shown = sharedDisplayScore(shape as any, a)!;
      const b = sharedDisplayBreakdown(shape as any, a)!;
      const measured = Object.values(b.shares!).reduce((n, v) => n + v, 0);
      // The bars carry the MEASUREMENT and the number carries the floor when the floor is doing the work, so the two
      // agree whenever the measurement reaches the minimum and the card marks the difference when it does not.
      expect(shown, JSON.stringify(shape.skills)).toBe(Math.max(ZERO_MATCH_DISPLAY, measured));
      expect(b.floorApplied === true, `floor flag for ${JSON.stringify(shape.skills)}`).toBe(shown > measured);
    }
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
    const full = sharedDisplayBreakdown(row as any, a, true, now)!;
    // The four parts, then the shares the card draws its bars from (owner, 21 Dec): the parts are still whole % of their
    // own maximum, and the shares are points of the printed number that add up to it.
    // `credited` and `floorApplied` are pulled out so they stay out of `parts`, which is compared whole below. Neither is
    // left unasserted: the floor flag is covered by the two cells above, and the credited record by the cell that follows.
    // 27 Dec 2026: the breakdown also carries how many of the four factors the row stated, for the card and the detail
    // to print beside the number. It is pulled out here like the shares and the credited record, and asserted below
    // against `credited` rather than left unasserted: the count is the four keys minus the ones credited.
    const { shares, credited: _credited, floorApplied: _floorApplied, statedFactors, ...parts } = full;
    expect(parts).toEqual({
      skills: b.stated.skills ? pct(b.skillsScore, 35) : null,
      experience: b.stated.experience ? pct(b.experienceScore, 30) : null,
      seniority: b.stated.seniority ? pct(b.seniorityScore, 20) : null,
      industry: b.stated.industry ? pct(b.industryScore, 15) : null,
      recency: pct(b.recencyScore, 5),
      ...(Object.keys(unstatedSidesFor(b)).length > 0 ? { unstated: unstatedSidesFor(b) } : {}),
    });
    expect(statedFactors).toBe(4 - Object.keys(_credited ?? {}).length);
    expect(shares).toBeTruthy();
    const sum = Object.values(shares!).reduce((n, v) => n + v, 0);
    expect(sum, "the bars must add up to the number the card prints").toBe(sharedDisplayScore(row as any, a, true, now));
  });

  it("credits exactly the parts the posting did not state (owner, 21 Dec)", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    // The card draws a credited share in a lighter fill and the detail marks it as credit rather than as a measurement,
    // so WHICH parts are credited is a visible claim and not a detail of the shape. It is driven off the scorer's own
    // `stated` record rather than a hand-written list, so the cell holds for any fixture instead of one row's data.
    const shapes = [
      row,
      { ...row, skills: [], description: "" },
      { ...row, experience: "6+ yrs", seniority: "senior", skills: ["React", "TypeScript"], description: "React TypeScript senior frontend" },
      { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes"] },
    ];
    const four = ["skills", "experience", "seniority", "industry"] as const;
    for (const shape of shapes) {
      const b = scoreJobRecommendation(shape as any, a!, now).breakdown;
      const full = sharedDisplayBreakdown(shape as any, a, true, now)!;
      for (const part of four) {
        expect(Boolean(full.credited?.[part]), `${part} credited for ${JSON.stringify(shape.skills)}`).toBe(!b.stated[part]);
      }
      // A breakdown with nothing credited carries no key at all, so a consumer reading the record cannot mistake an
      // empty object for "every part is a credit".
      const everyPartStated = four.every((part) => b.stated[part]);
      expect("credited" in full, `credited key for ${JSON.stringify(shape.skills)}`).toBe(!everyPartStated);
    }
  });

  it("gives a Free reader the same number as a Pro reader (owner, 15 Dec: the paywall is the skills list, not the arithmetic)", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const rich = { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes"], salary_min: 100000, salary_max: 200000, salary_text: "$100k - $200k", currency: "USD" };
    expect(sharedDisplayScore(rich as any, a, false, now)).toBe(sharedDisplayScore(rich as any, a, true, now));
    // And the skills comparison still reaches the number, which is what stops a Free feed printing one value: two postings
    // that differ only in which skills they list must not score the same.
    // Three skills on each side, deliberately: below three the skills part is unstated (a one- or two-skill posting
    // cannot be scored on skills evidence), so a two-skill pair would prove nothing about whether skills reach the
    // number - both sides would be unstated and equal by construction, which is a different fact.
    const matched = { ...rich, skills: ["React", "TypeScript", "Next.js"] };
    const foreign = { ...rich, skills: ["Welding", "Forklift", "Crane"] };
    expect(sharedDisplayScore(matched as any, a, false, now)).not.toBe(sharedDisplayScore(foreign as any, a, false, now));
  });

  it("returns null without saved answers, and null without a parsed resume", async () => {
    expect(sharedDisplayBreakdown(row as any, null)).toBeNull();
    vi.mocked(loadResumeProfileForRanking).mockResolvedValueOnce(null as any);
    const noResume = await loadDisplayScoreAnswers(db(prefs), "user");
    expect(sharedDisplayBreakdown(row as any, noResume)).toBeNull();
  });

  it("computes a Free reader's parts over the same row as the number (owner, 21 Dec: one input)", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const rich = { ...row, description: "senior graphql kubernetes dashboards", skills: ["GraphQL", "Kubernetes", "Docker"], salary_min: 100000, salary_max: 200000, salary_text: "$100k - $200k", currency: "USD" };
    // Three skills because the skills part is stated only from three up (21 Dec); below that it is unstated, and this
    // cell is about the parts behind the number, not about the threshold.
    // The number is the same for a Free and a Pro reader (owner, 15 Dec), so the parts behind it must be too. This is
    // the shape the owner reported on 21 Dec: a card whose number counted skills and whose explanation was computed
    // over a row the skills had been stripped from.
    expect(sharedDisplayBreakdown(rich as any, a, false, now)).toEqual(sharedDisplayBreakdown(rich as any, a, true, now));
    // And the part is really there, not merely equal on both sides: a posting that lists skills scores a skills part.
    expect(typeof sharedDisplayBreakdown(rich as any, a, false, now)!.skills).toBe("number");
  });

  it("a Free reader's explanation names every part the number counted, and only those", async () => {
    // The card builds its "You match this job on ..." sentence and its bars from the parts that are not null
    // (JobCardContent.tsx: whyBars), so the parts are the sentence. A posting whose only scoring part is skills is the
    // sharpest case: the number is made of the skills comparison, so the sentence has to name skills for a Free reader.
    const a = await loadDisplayScoreAnswers(db(prefs), "user");
    const now = Date.now();
    const skillsOnly = { ...row, title: "Frontend Engineer", description: "", experience: null, seniority: null, skills: ["React", "TypeScript", "Next.js"] };
    const b = scoreJobRecommendation(skillsOnly as any, a!, now).breakdown;
    const free = sharedDisplayBreakdown(skillsOnly as any, a, false, now)!;
    expect(b.stated.skills).toBe(true);
    const nonNull = ["skills", "experience", "seniority", "industry"].filter((k) => (free as any)[k] !== null);
    const counted = ["skills", "experience", "seniority", "industry"].filter((k) => (b.stated as any)[k]);
    expect(nonNull).toEqual(counted);
    const sides = unstatedSidesFor(b);
    expect(free.unstated ?? {}).toEqual(sides);
  });
});
