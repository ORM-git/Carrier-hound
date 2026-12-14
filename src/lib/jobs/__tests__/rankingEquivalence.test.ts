/**
 * Equivalence harness: the prepared-context ranking (src/lib/jobs/recommendations.ts) must return exactly what the
 * frozen pre-optimization copy (./recommendations.legacy.ts + ./eligibility.legacy.ts) returns, object for object,
 * on the same fixtures. Also counts regex compiles / country-table scans / scorer evaluations on those fixtures.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../experienceLevels", async (importOriginal) => {
  const m = await importOriginal<typeof import("../experienceLevels")>();
  return { ...m, isEarlyCareerJob: vi.fn(m.isEarlyCareerJob) };
});

import * as experienceLevels from "../experienceLevels";
import * as current from "../recommendations";
import * as legacy from "./recommendations.legacy";
import * as currentElig from "../eligibility";
import * as legacyElig from "./eligibility.legacy";
import { COUNTRY_CODE_TO_NAME } from "../../countries";
import type { OnboardingAnswers, ResumeRankingSignals } from "../recommendations";

const NOW = new Date("2026-11-25T12:00:00Z").getTime();
const hoursAgo = (h: number) => new Date(NOW - h * 3600e3).toISOString();

// ---------------------------------------------------------------- fixtures
const TITLES = [
  "Senior Software Engineer", "Junior Frontend Developer", "Staff C++ Engineer", "Node.js Backend Engineer",
  ".NET Developer", "Data Scientist", "Account Executive - Financial Services", "Executive Assistant, Marketing",
  "Product Manager", "Ingeniero de Software Sénior", "Développeur Full-Stack (Node.js)", "Head of Engineering",
  "Software Engineering Intern", "Founding Engineer", "Commercial Counsel", "Marketing Manager",
  "Principal Data Engineer", "VP Sales", "Registered Nurse", "", "Staff Accountant", "Sr. DevOps Engineer",
  "Entry Level Data Analyst", "Lead Product Designer", "C# / .NET Engineer", "Senior Data Analyst",
];
const LOCATIONS: [string | null, boolean | null, string | null, string | null, string | null][] = [
  // location, remote, remote_scope, country_code, remote_eligibility
  ["Remote", true, "worldwide", null, null],
  ["Remote - US", true, "remote", "US", "country_restricted"],
  ["Berlin, Germany", false, "onsite", "DE", null],
  ["Bangalore, India", false, null, "IN", null],
  ["Indianapolis, Indiana", false, "hybrid", "US", null],
  ["Santa Fe, New Mexico", false, null, null, null],
  ["Mexico City", false, null, "MX", null],
  ["London, UK", true, "hybrid", "GB", null],
  ["Work from anywhere", true, null, null, "worldwide"],
  [null, null, null, null, null],
  ["Remote (Canada)", true, "remote", null, null],
  ["Hybrid - Paris, France", false, "hybrid", "FR", null],
];
const CATEGORIES = ["software", "engineering", "data", "sales", "legal", null, "marketing", "design"];
const JOB_TYPES = ["full-time", "part-time", "contract", "internship", null, "job"];
const DATES = [hoursAgo(2), hoursAgo(2), hoursAgo(50), hoursAgo(400), hoursAgo(2000), null, "not-a-date"];
const SALARIES: Record<string, unknown>[] = [
  {}, { salary_max: 150000, currency: "USD" }, { salary_max: 40, salary_period: "hourly" },
  { salary_max: 3000 }, { salary_min: 2000000, currency: "INR" }, { salary_text: "€60,000 - €70,000" },
];

// ---------------------------------------------------------------- clause comparison
/**
 * The prefilter's rendered clause is the one field that may legitimately differ between current and legacy: it used to
 * be one leading-wildcard ILIKE arm per term and is now a single escaped `imatch` alternation. Comparing the string
 * would then fail on every improvement and pass on every regression, which is the wrong way round. So the clause is
 * compared by what it SELECTS over a probe set, and every other field of the prefilter object is still compared
 * object-for-object above.
 */
const CLAUSE_PROBE = [
  ...TITLES,
  "Backend Engineer", "Back-end Engineer", "Back end Engineer", "Backend Developer",
  "C++ Developer", "C Developer", "C# Engineer", "Node.js Engineer", "Nodejs Engineer", "Node Engineer",
  ".NET Developer", "NET Developer", "Ingeniero de Software Sénior", "Développeur Full-Stack (Node.js)",
  "Data Analyst", "Product Analyst", "Reporting Analyst", "Registered Nurse", "HR Business Partner",
  "UX Researcher", "Account Executive", "Executive Assistant", "SQL Analyst", "Español Support Engineer",
  "distributed-systems engineer", "Growth Engineer", "Statistician", "",
];

/** Titles a clause's title predicate selects. Understands both shapes it has ever had. */
function selectedTitles(clause: string | null | undefined): string[] {
  if (!clause) return [];
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (const ch of clause) {
    if (ch === '"') quoted = !quoted;
    if (!quoted) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  parts.push(current);

  const substrings: string[] = [];
  let alternation: RegExp | null = null;
  for (const part of parts) {
    const ilike = /^title\.ilike\.%(.*)%$/.exec(part);
    if (ilike) {
      substrings.push(ilike[1].toLowerCase());
      continue;
    }
    const imatch = /^title\.imatch\."\((.*)\)"$/.exec(part);
    if (imatch) alternation = new RegExp(imatch[1], "i");
  }
  const matches = (title: string) => {
    if (alternation) return alternation.test(title);
    const lower = title.toLowerCase();
    return substrings.some((term) => lower.includes(term));
  };
  return CLAUSE_PROBE.filter(matches);
}

function makeJobs(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const [location, remote, remote_scope, country_code, remote_eligibility] = LOCATIONS[(i * 7) % LOCATIONS.length];
    const date = DATES[(i * 5) % DATES.length];
    return {
      // Tied ids and duplicate dates on purpose so the id / date tie-breaks are exercised
      key: i,
      id: i % 17 === 0 ? "dup" : `job-${String(i).padStart(3, "0")}`,
      title: i % 41 === 40 ? null : TITLES[i % TITLES.length],
      category: CATEGORIES[(i * 3) % CATEGORIES.length],
      location, remote, remote_scope, country_code, remote_eligibility,
      country: i % 9 === 0 ? "India" : null,
      job_type: JOB_TYPES[(i * 11) % JOB_TYPES.length],
      posted_at: i % 2 ? date : null,
      created_at: i % 2 ? null : date,
      first_seen_at: i % 13 === 0 ? hoursAgo(10) : null,
      company: `Co ${i % 6}`,
      skills: i % 4 === 0 ? ["C++", "Node.js", ".NET", "SQL"] : i % 4 === 1 ? ["Python", "Tableau"] : null,
      description: i % 3 === 0 ? "We use C++, Node.js and .NET; Kubernetes, Español, ingeniería." : null,
      ...SALARIES[i % SALARIES.length],
    };
  });
}

const LONG_SKILL = "distributed-systems ".repeat(30).trim(); // long term: compiled per call, never cached
const RESUMES: Record<string, ResumeRankingSignals | null | undefined> = {
  undefined: undefined,
  null: null, // also what the route passes when the Step 2 flag is disabled
  empty: {},
  emptyArrays: { jobTitles: [], skills: [], preferredRoles: [] },
  blank: { jobTitles: ["  "], skills: ["", " "], preferredRoles: ["\t"], yearsOfExperience: 3 },
  real: {
    jobTitles: ["Backend Engineer", "Data Analyst"],
    preferredRoles: ["Senior Software Engineer"],
    skills: ["C++", "Node.js", ".NET", "SQL", "Español", "ingeniería", "c", LONG_SKILL],
  },
  skillsOnly: { skills: ["Python", "Tableau", "Kubernetes"] },
  titlesOnly: { jobTitles: ["Commercial Counsel"] },
};
const ROLE_SETS: (string[] | undefined)[] = [
  ["Software Engineer"], ["Data Scientist", "ML Engineer"], ["Account Executive"], ["Ingeniero de Software"],
  ["C++ Developer"], [], undefined, ["Product Designer", "UX"],
];
const LEVELS = ["entry", "intern", "mid", "senior", "lead", null, "MID "];
const REMOTES = ["remote", "hybrid", "onsite", "any", null];
const LOCATION_PREFS: Pick<OnboardingAnswers, "locations" | "country" | "countryCode">[] = [
  {}, { locations: ["United States"] }, { locations: ["India"], countryCode: "IN" },
  { locations: ["European Union", "Remote"] }, { country: "Germany" }, { locations: ["Worldwide"] },
  { locations: ["Mexico"] },
];

function answerCases(): (OnboardingAnswers | null | undefined)[] {
  const out: (OnboardingAnswers | null | undefined)[] = [null, undefined, {}];
  const resumeKeys = Object.keys(RESUMES);
  for (const rk of resumeKeys) out.push({ resumeProfile: RESUMES[rk] }); // no onboarding answers, resume-only path
  let k = 0;
  // Every role set x level (resume variant cycling), plus every level x resume variant on one role set
  const combos: [string[] | undefined, string | null, string][] = [];
  for (const roles of ROLE_SETS) for (const lvl of LEVELS) combos.push([roles, lvl, resumeKeys[combos.length % resumeKeys.length]]);
  for (const lvl of LEVELS) for (const rk of resumeKeys) combos.push([ROLE_SETS[0], lvl, rk]);
  for (const [roles, experienceLevel, rk] of combos) {
    {
      {
        out.push({
          roles, experienceLevel,
          remotePreference: REMOTES[k % REMOTES.length],
          ...LOCATION_PREFS[k % LOCATION_PREFS.length],
          categories: k % 3 === 0 ? ["software", "data"] : undefined,
          employmentTypes: k % 4 === 0 ? ["full-time"] : k % 4 === 1 ? ["contract", "internship"] : undefined,
          minSalary: k % 5 === 0 ? 50000 : null,
          salaryCurrency: k % 10 === 0 ? "EUR" : null,
          resumeProfile: RESUMES[rk],
        });
        k++;
      }
    }
  }
  // Full remote x location cross on one profile
  for (const remotePreference of REMOTES) for (const lp of LOCATION_PREFS) {
    out.push({ roles: ["Software Engineer"], experienceLevel: "mid", remotePreference, ...lp, resumeProfile: RESUMES.real });
  }
  return out;
}

// ---------------------------------------------------------------- counters
const counts = { regex: 0, countryScans: 0 };
let counting = false;
const RealRegExp = globalThis.RegExp;
const realEntries = Object.entries;
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  globalThis.RegExp = new Proxy(RealRegExp, {
    construct(t, args, nt) {
      if (counting) counts.regex++;
      return Reflect.construct(t, args, nt);
    },
  });
  Object.entries = ((o: any) => {
    if (counting && o === COUNTRY_CODE_TO_NAME) counts.countryScans++;
    return realEntries(o);
  }) as typeof Object.entries;
});
afterAll(() => {
  globalThis.RegExp = RealRegExp;
  Object.entries = realEntries;
  vi.useRealTimers();
});

function measure<T>(fn: () => T) {
  const early = vi.mocked(experienceLevels.isEarlyCareerJob);
  early.mockClear();
  counts.regex = 0;
  counts.countryScans = 0;
  counting = true;
  try {
    const result = fn();
    return { result, regex: counts.regex, countryScans: counts.countryScans, seniorityEvals: early.mock.calls.length };
  } finally {
    counting = false;
  }
}

// ---------------------------------------------------------------- tests
describe("ranking equivalence with the frozen baseline implementation", () => {
  const jobs = makeJobs(80);
  const cases = answerCases();

  it("returns identical complete ranked output for every answers case", () => {
    let nonEmpty = 0;
    for (const a of cases) {
      const before = legacy.rankJobsByRecommendation(jobs, a);
      const after = current.rankJobsByRecommendation(jobs, a);
      expect(after, JSON.stringify(a)).toStrictEqual(before);
      if (after.length > 0 && a && Object.keys(a).length > 1) nonEmpty++;
    }
    // Guard against a vacuous comparison: most personalized cases must actually rank something
    expect(nonEmpty).toBeGreaterThan(cases.length / 2);
  });

  it("the clause comparison can tell two clauses apart", () => {
    // Without this, a helper that returned [] for everything would make the comparison above pass on any change.
    const clause = current.buildRelevancePrefilter({ roles: ["Backend Engineer"], skills: [] } as any);
    expect(clause).not.toBeNull();
    const picked = selectedTitles(clause!.orClause);
    expect(picked.length).toBeGreaterThan(0);
    expect(picked).toContain("Backend Engineer");
    expect(picked).toContain("Senior Software Engineer");
    expect(picked).not.toContain("Registered Nurse");
    expect(picked).not.toContain("Account Executive");
  });

  it("exported helpers return identical results per job", () => {
    let clausesCompared = 0;
    for (const a of cases.filter((c, i) => c && i % 4 === 0) as OnboardingAnswers[]) {
      for (const job of jobs) {
        expect(current.scoreJobRecommendation(job, a)).toStrictEqual(legacy.scoreJobRecommendation(job, a));
        expect(current.isRelevantToProfile(job, a)).toBe(legacy.isRelevantToProfile(job, a));
        expect(current.scoreResumeMatch(job, a.resumeProfile)).toStrictEqual(legacy.scoreResumeMatch(job, a.resumeProfile));
      }
      // Owner P0 (6 Dec): the SQL prefilter intentionally caps saved roles at the top 3. Compare
      // against the legacy output with the same cap applied, so drift in everything EXCEPT the
      // intentional cap still fails here.
      const legacyCapped = legacy.buildRelevancePrefilter({ ...a, roles: (a.roles || []).slice(0, 3) });
      const got = current.buildRelevancePrefilter(a);
      // Everything but the rendered clause stays object-for-object, so drift anywhere else still fails here.
      expect({ ...got, orClause: "" }).toStrictEqual({ ...legacyCapped, orClause: "" });
      // And the clause itself has to select the same titles, which is the property the string used to stand in for.
      expect(selectedTitles(got?.orClause), JSON.stringify(a)).toStrictEqual(selectedTitles(legacyCapped?.orClause));
      if (got?.orClause) clausesCompared++;
    }
    // Guard against a vacuous comparison: a case with no clause selects nothing from both sides and would pass without
    // comparing anything at all.
    expect(clausesCompared).toBeGreaterThan(0);
    for (const t of [...TITLES, null, "HR Business Partner", "UX Researcher"]) {
      expect(current.fieldsForTitle(t)).toStrictEqual(legacy.fieldsForTitle(t));
    }
  });

  it("eligibility helpers match the old module for raw and normalized countries", () => {
    for (const lp of [...LOCATION_PREFS, { locations: ["Indiana"] }, { locations: ["New Mexico", "UK", "APAC"] }]) {
      const locs = [...(lp.locations || []), ...(lp.country ? [lp.country] : []), ...(lp.countryCode ? [lp.countryCode] : [])];
      const norm = currentElig.normalizeUserCountries(locs);
      expect(norm).toStrictEqual(legacyElig.normalizeUserCountries(locs));
      for (const job of jobs) {
        const old = legacyElig.isJobEligible(job, locs);
        expect(currentElig.isJobEligible(job, locs)).toBe(old);
        expect(currentElig.isJobEligible(job, norm)).toBe(old);
      }
      expect(currentElig.applyEligibilityFilter(jobs, locs)).toStrictEqual(legacyElig.applyEligibilityFilter(jobs, locs));
    }
  });

  it("keeps the resume boost and qualification rules for real resumes", () => {
    const a: OnboardingAnswers = { roles: ["Software Engineer"], experienceLevel: "mid", resumeProfile: RESUMES.real };
    const ranked = current.rankJobsByRecommendation(jobs, a);
    expect(ranked).toStrictEqual(legacy.rankJobsByRecommendation(jobs, a));
    const withoutResume = new Map(current.rankJobsByRecommendation(jobs, { ...a, resumeProfile: null }).map((j) => [j.key, j.matchScore]));
    // The resume never qualifies a job the base answers reject, and it does boost some scores
    expect(ranked.every((j) => withoutResume.has(j.key))).toBe(true);
    expect(ranked.some((j) => j.matchScore! > withoutResume.get(j.key)!)).toBe(true);
  });

  it("cold and warm calls agree, and no user-derived state leaks between calls", async () => {
    const a: OnboardingAnswers = { roles: ["C++ Developer"], experienceLevel: "senior", locations: ["India"], resumeProfile: RESUMES.real };
    const b: OnboardingAnswers = { roles: ["Account Executive"], remotePreference: "onsite", resumeProfile: RESUMES.titlesOnly };
    vi.resetModules();
    counts.regex = 0;
    counting = true;
    const cold = await import("../recommendations").finally(() => (counting = false));
    // Static keyword + country regexes are compiled once here, on the cold path only
    console.log("[ranking-cold-import] regexes compiled at module load:", counts.regex);
    expect(counts.regex).toBeGreaterThan(0);
    const coldA = cold.rankJobsByRecommendation(jobs, a);
    for (const c of cases) current.rankJobsByRecommendation(jobs, c); // warm the long-lived module with every profile
    expect(current.rankJobsByRecommendation(jobs, a)).toStrictEqual(coldA);
    expect(current.rankJobsByRecommendation(jobs, b)).toStrictEqual(legacy.rankJobsByRecommendation(jobs, b));
    expect(current.rankJobsByRecommendation(jobs, a)).toStrictEqual(legacy.rankJobsByRecommendation(jobs, a));
  });

  it("compiles no more regexes, scans no country tables and evaluates no more seniority than the frozen baseline", () => {
    const rows: Record<string, unknown>[] = [];
    const scenarios: [string, OnboardingAnswers][] = [
      ["no resume", { roles: ["Software Engineer"], experienceLevel: "mid", locations: ["United States"], remotePreference: "remote" }],
      ["blank resume", { roles: ["Software Engineer"], experienceLevel: "mid", locations: ["United States"], resumeProfile: RESUMES.blank }],
      ["real resume", { roles: ["Software Engineer"], experienceLevel: "mid", locations: ["United States"], resumeProfile: RESUMES.real }],
      ["resume only", { resumeProfile: RESUMES.real }],
    ];
    for (const [name, a] of scenarios) {
      const before = measure(() => legacy.rankJobsByRecommendation(jobs, a));
      const after = measure(() => current.rankJobsByRecommendation(jobs, a));
      const afterHalf = measure(() => current.rankJobsByRecommendation(jobs.slice(0, 60), a));
      expect(after.result).toStrictEqual(before.result);
      // The copy was re-frozen at the current formula on 14 Dec, so the two sides now do the same work. This stays a
      // guard in the direction that matters: a change that starts compiling more regexes than the frozen baseline
      // fails here. It used to assert strictly fewer, which only held while the baseline was the pre-optimization code.
      expect(after.regex).toBeLessThanOrEqual(before.regex);
      expect(after.seniorityEvals).toBeLessThanOrEqual(before.seniorityEvals);
      expect(after.countryScans).toBe(0);
      // Regex compiles depend on the profile only, never on how many jobs are ranked
      expect(afterHalf.regex).toBe(after.regex);
      rows.push({
        scenario: name, jobs: jobs.length,
        regexBefore: before.regex, regexAfter: after.regex,
        countryScansBefore: before.countryScans, countryScansAfter: after.countryScans,
        seniorityEvalsBefore: before.seniorityEvals, seniorityEvalsAfter: after.seniorityEvals,
      });
    }
    // Without resume signals the base score is reused: one scorer evaluation per job instead of two (+1 filter recheck)
    expect(rows[0].seniorityEvalsAfter as number).toBeLessThanOrEqual(jobs.length);
    console.log("[ranking-call-counts]", JSON.stringify(rows));
  });
});
