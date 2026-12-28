import { describe, it, expect } from "vitest";
import {
  hasOnboardingAnswers,
  scoreJobRecommendation,
  rankJobsByRecommendation,
  unstatedSidesFor,
  partSharesFor,
  SCORE_PART_MAX,
  SCORE_PART_WEIGHTS,
  OnboardingAnswers,
} from "@/lib/jobs/recommendations";
import {
  normalizeUserCountries,
  isJobEligible,
  applyEligibilityFilter,
} from "@/lib/jobs/eligibility";
import {
  getCountryName,
  getCountryFilterClause,
  matchCountryWithStrictFallback,
} from "@/lib/countries";
import {
  capJobsPerCompany,
  buildCompanyGroupIdMap,
  CompanyGroupSecretMissingError,
} from "@/lib/jobs/capping";

describe("Deterministic Recommendation Scoring Engine", () => {
  describe("hasOnboardingAnswers", () => {
    it("returns false for null, undefined, or empty answers", () => {
      expect(hasOnboardingAnswers(null)).toBe(false);
      expect(hasOnboardingAnswers(undefined)).toBe(false);
      expect(hasOnboardingAnswers({})).toBe(false);
      expect(
        hasOnboardingAnswers({
          roles: [],
          experienceLevel: null,
          remotePreference: null,
          locations: [],
          employmentTypes: [],
          categories: [],
        })
      ).toBe(false);
    });

    it("returns true when any question has been answered", () => {
      expect(hasOnboardingAnswers({ roles: ["Frontend Developer"] })).toBe(true);
      expect(hasOnboardingAnswers({ experienceLevel: "senior" })).toBe(true);
      expect(hasOnboardingAnswers({ remotePreference: "remote" })).toBe(true);
      expect(hasOnboardingAnswers({ locations: ["Worldwide / Remote"] })).toBe(true);
      expect(hasOnboardingAnswers({ employmentTypes: ["full-time"] })).toBe(true);
      expect(hasOnboardingAnswers({ categories: ["engineering"] })).toBe(true);
    });
  });

  describe("scoreJobRecommendation: the number is the resume against the job (owner, 14 Dec)", () => {
    const resume = {
      jobTitles: ["Frontend Engineer"],
      preferredRoles: ["Frontend Engineer"],
      skills: ["React", "TypeScript", "JavaScript"],
      yearsOfExperience: 4,
    };
    const answers: OnboardingAnswers = { resumeProfile: resume };
    const now = Date.parse("2026-12-14T00:00:00Z");

    it("scores a job that fits the resume above one that does not, on the same four parts", () => {
      const fitting = scoreJobRecommendation(
        { title: "Frontend Engineer", category: "engineering", seniority: "mid", description: "React and TypeScript.", posted_at: "2026-12-13T00:00:00Z" },
        answers,
        now
      );
      const foreign = scoreJobRecommendation(
        { title: "Warehouse Operative", category: "logistics", seniority: "mid", description: "Forklift and picking.", posted_at: "2026-12-13T00:00:00Z" },
        answers,
        now
      );
      expect(fitting.score).toBeGreaterThan(foreign.score);
      const b = fitting.breakdown;
      expect(b.skillsScore).toEqual(expect.any(Number));
      expect(b.experienceScore).toEqual(expect.any(Number));
      expect(b.seniorityScore).toEqual(expect.any(Number));
      expect(b.industryScore).toEqual(expect.any(Number));
      expect(b.recencyScore).toEqual(expect.any(Number));
      for (const score of [b.skillsScore, b.experienceScore, b.seniorityScore, b.industryScore, b.recencyScore]) {
        expect(Number.isFinite(score)).toBe(true);
      }
      expect(b.stated).toEqual({
        skills: expect.any(Boolean),
        experience: expect.any(Boolean),
        seniority: expect.any(Boolean),
        industry: expect.any(Boolean),
      });
      const shares = partSharesFor(b);
      expect(
        (shares.skills ?? 0) + (shares.experience ?? 0) + (shares.seniority ?? 0) + (shares.industry ?? 0) + (shares.role ?? 0)
      ).toBeCloseTo(fitting.score, 6);
      const parts = [
        ["skills", b.skillsScore, b.stated.skills],
        ["experience", b.experienceScore, b.stated.experience],
        ["seniority", b.seniorityScore, b.stated.seniority],
        ["industry", b.industryScore, b.stated.industry],
      ] as const;
      for (const [key, points, isStated] of parts) {
        if (isStated) {
          expect(shares[key]).toBeCloseTo(
            99 * SCORE_PART_WEIGHTS[key] * Math.min(1, points / SCORE_PART_MAX[key]),
            6
          );
        }
      }
    });

    it("has no base: a reader with no resume scores nothing, whatever their preferences say", () => {
      const noResume: OnboardingAnswers = { roles: ["Frontend Engineer"], remotePreference: "remote", experienceLevel: "mid" };
      const job = { title: "Frontend Engineer", category: "engineering", remote: true, job_type: "full-time" };
      expect(scoreJobRecommendation(job, noResume, now).score).toBe(0);
    });

    it("a part the job does not state is excluded from the mix rather than scored as zero", () => {
      // Rewritten 14 Dec with the one-sided experience rule. The part used to be "stated" whenever the job stated a
      // LEVEL, because it scored the resume against the midpoint of that level: a posting that asked for no years still
      // produced an experience score, and a reader above the midpoint was zeroed on a row whose own years chip read
      // "0+ years". Stated now means the job states years. Same resume, same job, one posting says "5+ years" and the
      // other says nothing: the silent one leaves the part out of the mix instead of being marked down for the missing
      // sentence. If this assertion ever passes with the level-driven rule again, the chip and the tile have started
      // disagreeing about whether the job stated a requirement.
      const stated = scoreJobRecommendation({ title: "Senior Frontend Engineer", category: "engineering", seniority: "senior", description: "React. 5+ years of experience required." }, answers, now);
      const unstated = scoreJobRecommendation({ title: "Senior Frontend Engineer", category: "engineering", seniority: "senior", description: "React." }, answers, now);
      expect(stated.breakdown.stated.experience).toBe(true);
      expect(unstated.breakdown.stated.experience).toBe(false);
      expect(unstated.score).toBeGreaterThan(0);
    });

    it("experience is one-sided: meeting or beating the stated years is full credit, only a shortfall costs", () => {
      // The symmetric rule this replaces punished a reader for being more experienced than the posting asked for, which
      // is the seniority part's question. 4 years against "2+ years" and against "4+ years" are both full credit; the
      // same 4 years against "10+ years" is a 6-year shortfall, which is the bottom of the ramp.
      const ask = (desc: string) => scoreJobRecommendation({ title: "Frontend Engineer", category: "engineering", description: desc }, answers, now);
      expect(ask("React. 2+ years of experience.").breakdown.experienceScore).toBe(SCORE_PART_MAX.experience);
      expect(ask("React. 4+ years of experience.").breakdown.experienceScore).toBe(SCORE_PART_MAX.experience);
      expect(ask("React. 10+ years of experience.").breakdown.experienceScore).toBe(0);
      expect(ask("React. 6+ years of experience.").breakdown.experienceScore).toBeGreaterThan(0);
      expect(ask("React. 6+ years of experience.").breakdown.experienceScore).toBeLessThan(SCORE_PART_MAX.experience);
    });

    it("a job that lists no skills and mentions none of yours leaves the skills part unstated, not a zero", () => {
      // Owner, 14 Dec: a stated zero is only legitimate when the job stated something. Measured on the 600 newest rows,
      // 373 list no skills of their own (62%) and every one of them produced a stated 0 of 35 - the largest part filled
      // with a guess about a posting that said nothing. Silence is unstated now, and names the job as the silent side.
      // 20 Dec (row 2): assert the state, not the sentence. The reason string moved when the evidence set landed, and a
      // cell pinned to the old wording reds on copy instead of behaviour - which is exactly what it did on #2900.
      const silent = scoreJobRecommendation(
        { title: "Controls Engineer", category: "engineering", description: "PLC programming and industrial controls." },
        answers,
        now
      );
      expect(silent.breakdown.stated.skills).toBe(false);
      expect(unstatedSidesFor(silent.breakdown).skills).toBe("job");
      expect(silent.breakdown.skillsScore).toBe(0);
    });

    it("a body under the derivation's 60-character floor evidences nothing, so the part is unstated", () => {
      // 20 Dec (row 2), inverted from the old expectation on purpose. The evidence set is derived by extractSkillsFromJob,
      // which ignores a body under 60 characters - the same floor the write-time derivation (deriveScoringInputs) applies,
      // because a body that short cannot state a requirement. This description is 57 characters and names React, so the
      // old plain scan of any body matched it and paid; the evidence set does not, and the part is unstated for every
      // candidate. What was lost: a match on a stub-length body, and a resume skill outside the taxonomy named in any
      // body. What was bought: one evidence set on every path, so the same job scores the same on the feed, the detail and
      // the Tracker instead of on whichever text the route happened to fetch.
      const short = scoreJobRecommendation(
        { title: "Controls Engineer", category: "engineering", description: "PLC work with a React dashboard for the operator console." },
        answers,
        now
      );
      expect(short.breakdown.stated.skills).toBe(false);
      expect(unstatedSidesFor(short.breakdown).skills).toBe("job");
    });

    it("a taxonomy skill named in a substantive body still earns the part", () => {
      // The other half of the answer, so the floor is the only thing that costs a mention: at or above 60 characters the
      // same function the write-time derivation calls scans the body, and a match still pays.
      const found = scoreJobRecommendation(
        { title: "Controls Engineer", category: "engineering", description: "PLC work with a React dashboard for the operator console, plus on-call rotation and code review." },
        answers,
        now
      );
      expect(found.breakdown.stated.skills).toBe(true);
      expect(found.breakdown.skillsScore).toBeGreaterThan(0);
    });

    it("a job that lists its own skills and matches none of yours is still a real zero", () => {
      // The other side of the rule: the employer asked, the answer is no.
      const explicit = scoreJobRecommendation(
        { title: "Controls Engineer", category: "engineering", skills: ["PLC", "SCADA", "Ladder Logic"], description: "Industrial controls." },
        answers,
        now
      );
      expect(explicit.breakdown.stated.skills).toBe(true);
      expect(explicit.breakdown.skillsScore).toBe(0);
    });

    it("a job that states no years leaves the experience part unstated and names the job as the silent side", () => {
      const silent = scoreJobRecommendation({ title: "Senior Frontend Engineer", category: "engineering", seniority: "senior", description: "React." }, answers, now);
      expect(silent.breakdown.stated.experience).toBe(false);
      expect(unstatedSidesFor(silent.breakdown).experience).toBe("job");
      expect(silent.reasons.join(" ")).toContain("does not state how many years");
    });

    it("recency is not part of the number: a fresh and an old copy of the same job score the same", () => {
      const fresh = scoreJobRecommendation({ title: "Frontend Engineer", category: "engineering", description: "React.", posted_at: "2026-12-13T00:00:00Z" }, answers, now);
      const old = scoreJobRecommendation({ title: "Frontend Engineer", category: "engineering", description: "React.", posted_at: "2026-09-01T00:00:00Z" }, answers, now);
      expect(old.score).toBe(fresh.score);
      expect(old.breakdown.recencyScore).toBeLessThan(fresh.breakdown.recencyScore);
    });
  });

  describe("rankJobsByRecommendation", () => {
    const resume = { jobTitles: ["Backend Engineer"], preferredRoles: ["Backend Engineer"], skills: ["Node.js", "SQL"], yearsOfExperience: 5 };
    const answers: OnboardingAnswers = { resumeProfile: resume };

    it("sorts by the score it prints, then by recency", () => {
      const jobs = [
        { id: "old-strong", title: "Backend Engineer", category: "engineering", description: "Node.js and SQL.", posted_at: "2026-10-01T00:00:00Z" },
        { id: "new-weak", title: "Barista", category: "hospitality", description: "Coffee.", posted_at: "2026-12-13T00:00:00Z" },
        { id: "new-strong", title: "Backend Engineer", category: "engineering", description: "Node.js and SQL.", posted_at: "2026-12-13T00:00:00Z" },
      ];
      const ranked = rankJobsByRecommendation(jobs, answers, Date.parse("2026-12-14T00:00:00Z"));
      // Two rows share the top score, so recency orders them - that is the claim here. The off-field row is served
      // rather than dropped (owner, 14 Dec: the relevance gate is ours, not the reader's, and this reader set no hard
      // preference to exclude it), so it comes last on a real 0 instead of vanishing.
      expect(ranked.map((j) => j.id)).toEqual(["new-strong", "old-strong", "new-weak"]);
      expect(ranked[0].matchScore).toBe(ranked[1].matchScore);
      expect(ranked[2].matchScore).toBe(0);
    });

    it("respects salary and country preferences as hard filters", () => {
      const filterAnswers: OnboardingAnswers = {
        resumeProfile: resume,
        locations: ["United States"],
        minSalary: 120000,
      };
      const lowSalaryJob = { id: "low-pay", title: "Backend Engineer", remote: true, location: "Remote", country_code: "US", salary_max: 60000, salary_period: "yearly" };
      const foreignCountryJob = { id: "foreign-country", title: "Backend Engineer", remote: false, location: "Berlin, Germany", country_code: "DE", salary_max: 140000 };
      const qualifyingJob = { id: "qualifying", title: "Backend Engineer", remote: true, location: "Remote (US)", country_code: "US", salary_max: 150000, salary_period: "yearly" };

      expect(scoreJobRecommendation(lowSalaryJob, filterAnswers).score).toBe(0);
      expect(scoreJobRecommendation(foreignCountryJob, filterAnswers).score).toBe(0);
      expect(scoreJobRecommendation(qualifyingJob, filterAnswers).score).toBeGreaterThan(0);

      const ranked = rankJobsByRecommendation([lowSalaryJob, foreignCountryJob, qualifyingJob], filterAnswers);
      expect(ranked.length).toBe(1);
      expect(ranked[0].id).toBe("qualifying");
    });

    it("falls back to latest jobs (posted_at DESC) when user has no answers", () => {
      const jobs = [
        { id: "old", title: "Backend Engineer", posted_at: "2026-11-01T00:00:00Z" },
        { id: "newest", title: "Sales Person", posted_at: "2026-11-15T00:00:00Z" },
        { id: "middle", title: "Designer", posted_at: "2026-11-10T00:00:00Z" },
      ];

      const ranked = rankJobsByRecommendation(jobs, null);
      expect(ranked.map((j) => j.id)).toEqual(["newest", "middle", "old"]);
    });

    it("handles empty and single-item arrays safely", () => {
      expect(rankJobsByRecommendation([], null)).toEqual([]);
      expect(rankJobsByRecommendation([], { roles: ["Engineer"] })).toEqual([]);
      const single = [{ id: "one", title: "Developer" }];
      expect(rankJobsByRecommendation(single, { roles: ["Developer"] })).toHaveLength(1);
    });

    it("deterministic paging over a 700-row fixture: pages 16 and 17 have zero overlap, zero gaps, and honest totalCount", () => {
      // 700-row fixture with identical scores, same dates, varied IDs to force deterministic tie-breaking
      const fixture = Array.from({ length: 700 }, (_, i) => ({
        id: `job-uuid-${String(i).padStart(4, "0")}`,
        title: "Software Engineer",
        remote: true,
        posted_at: "2026-11-10T12:00:00Z",
        created_at: "2026-11-10T12:00:00Z",
      }));

      const answers: OnboardingAnswers = {
        roles: ["Software Engineer"],
        remotePreference: "remote",
      };

      const ranked = rankJobsByRecommendation(fixture, answers);
      expect(ranked).toHaveLength(700);

      const pageSize = 20;
      // Page 16: items index 300 to 319 (0-indexed: (16-1)*20 = 300)
      const page16From = (16 - 1) * pageSize;
      const page16 = ranked.slice(page16From, page16From + pageSize);

      // Page 17: items index 320 to 339
      const page17From = (17 - 1) * pageSize;
      const page17 = ranked.slice(page17From, page17From + pageSize);

      expect(page16).toHaveLength(20);
      expect(page17).toHaveLength(20);

      // 1. Assert zero overlap between adjacent pages
      const page16Ids = new Set(page16.map((j) => j.id));
      const page17Ids = new Set(page17.map((j) => j.id));
      page17Ids.forEach((id) => {
        expect(page16Ids.has(id)).toBe(false);
      });

      // 2. Assert zero gaps between adjacent pages
      const lastOf16 = page16[page16.length - 1];
      const firstOf17 = page17[0];
      const indexOfLast16 = ranked.findIndex((j) => j.id === lastOf16.id);
      const indexOfFirst17 = ranked.findIndex((j) => j.id === firstOf17.id);
      expect(indexOfFirst17).toBe(indexOfLast16 + 1);

      // 3. Honest totalCount matches the fixed pool size
      expect(ranked.length).toBe(700);

      // 4. Also assert deterministic unpersonalized fallback over the same 700-row fixture
      const fallbackRanked = rankJobsByRecommendation(fixture, null);
      const fallbackP16 = fallbackRanked.slice(page16From, page16From + pageSize);
      const fallbackP17 = fallbackRanked.slice(page17From, page17From + pageSize);
      const fb16Ids = new Set(fallbackP16.map((j) => j.id));
      fallbackP17.forEach((j) => {
        expect(fb16Ids.has(j.id)).toBe(false);
      });
      const lastFb16 = fallbackP16[fallbackP16.length - 1];
      const firstFb17 = fallbackP17[0];
      expect(fallbackRanked.findIndex((j) => j.id === firstFb17.id)).toBe(
        fallbackRanked.findIndex((j) => j.id === lastFb16.id) + 1
      );
    });

  });

  describe("Country Eligibility & Capping Helpers", () => {
    it("normalizes user countries, checks eligibility, and filters lists accurately", () => {
      expect(normalizeUserCountries(null)).toEqual({ codes: [], names: [] });
      expect(normalizeUserCountries(["Worldwide", "US", "UK", "EU", "Germany", "India (IN)", "Mars Colony"])).toEqual(
        expect.objectContaining({
          codes: expect.arrayContaining(["US", "GB", "DE", "IN", "FR"]),
          names: expect.arrayContaining(["United States", "United Kingdom", "Germany", "India", "Mars Colony"]),
        })
      );

      expect(getCountryName(null)).toBeNull();
      expect(getCountryName("US")).toBe("United States");
      expect(getCountryName("ZZ")).toBeNull();

      expect(getCountryFilterClause("ZZ")).toBeNull();
      expect(getCountryFilterClause("IN")).toContain("Indiana");
      expect(getCountryFilterClause("MX")).toContain("New Mexico");
      expect(getCountryFilterClause("CA")).toContain("Canada");

      expect(matchCountryWithStrictFallback("US", "Austin", "all")).toBe(true);
      expect(matchCountryWithStrictFallback("IN", "Mumbai", "IN")).toBe(true);
      expect(matchCountryWithStrictFallback(null, "Indianapolis, Indiana", "IN")).toBe(false);
      expect(matchCountryWithStrictFallback(null, "Bengaluru, India", "IN")).toBe(true);
      expect(matchCountryWithStrictFallback(null, "Santa Fe, New Mexico", "MX")).toBe(false);
      expect(matchCountryWithStrictFallback(null, "Mexico City, Mexico", "MX")).toBe(true);
      expect(matchCountryWithStrictFallback(null, "Anywhere", "ZZ")).toBe(false);

      expect(isJobEligible({ location: "Berlin" }, ["US"], { filterEnabled: false })).toBe(true);
      expect(isJobEligible({ location: "Berlin" }, [])).toBe(true);
      expect(isJobEligible({ remote: true, location: "Remote" }, ["US"])).toBe(true);
      expect(isJobEligible({ remote: true, location: "Bengaluru, India" }, ["US"])).toBe(false);
      expect(isJobEligible({ remote: true, location: "Indianapolis, Indiana" }, ["US"])).toBe(true);
      expect(isJobEligible({ remote: true, location: "Mexico City, Mexico" }, ["US"])).toBe(false);
      expect(isJobEligible({ remote: false, location: "Berlin, DE" }, ["US"])).toBe(false);

      const filterDisabled = applyEligibilityFilter([{ location: "Berlin" }], ["US"], { filterEnabled: false });
      expect(filterDisabled.filteredOut).toBe(0);

      const filterEmptyLocs = applyEligibilityFilter([{ location: "Berlin" }], []);
      expect(filterEmptyLocs.appliedEligibility).toBeNull();

      const filterMixed = applyEligibilityFilter(
        [
          { location: "Austin, United States", country_code: "US" },
          { location: "Berlin, Germany", country_code: "DE" },
        ],
        ["US"]
      );
      expect(filterMixed.eligibleJobs).toHaveLength(1);
      expect(filterMixed.filteredOut).toBe(1);
    });

    it("caps jobs per company and builds HMAC companyGroupId maps safely", async () => {
      expect(capJobsPerCompany([])).toEqual([]);
      const jobs = [
        { id: "1", company: "Acme" },
        { id: "2", company: "Acme" },
        { id: "3", company: "Acme" },
        { id: "4", company: "Verified Employer" },
        { id: "5", company: "" },
        { id: "6", company: "" },
      ];
      const capped = capJobsPerCompany(jobs, 2, 3);
      expect(capped).toHaveLength(6);
      expect(capped.slice(0, 3).map((j) => j.id)).toEqual(["1", "2", "4"]);

      const emptyMap = await buildCompanyGroupIdMap([null, undefined, ""], null);
      expect(emptyMap.size).toBe(0);

      await expect(buildCompanyGroupIdMap(["comp-1"], "")).rejects.toThrow(CompanyGroupSecretMissingError);

      const validMap = await buildCompanyGroupIdMap(["comp-1", "comp-2", "comp-1"], "test-secret-key-123");
      expect(validMap.size).toBe(2);
      expect(validMap.get("comp-1")).toHaveLength(12);
    });
  });
});
