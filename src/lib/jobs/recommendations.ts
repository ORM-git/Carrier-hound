/**
 * src/lib/jobs/recommendations.ts
 *
 * Deterministic recommendation scoring engine for CareerMonke: the ONE scoring path for every recommendation
 * surface (/api/jobs/recommended, the jobs service, Top 10, the daily digest). Jobs that fail the relevance gate
 * (isRelevantToProfile: no overlap with the user's target role, field or skills) are never recommended.
 * Ranks active jobs against user onboarding answers:
 * 1. Target Role / Category match (up to 40 pts)
 * 2. Location / Work Model (Remote) match (up to 30 pts)
 * 3. Experience / Seniority level match (up to 20 pts)
 * 4. Employment / Job Type match (up to 10 pts)
 * 5. Freshness recency tie-breaker (up to 5 pts)
 * 6. Parsed resume / LinkedIn PDF boost (up to 15 pts, soft only; never a hard filter)
 *
 * Fallback when user has no answers: latest jobs (ordered by posted_at DESC).
 * Strictly non-AI, zero external calls, pure TypeScript scoring.
 */


import { isJobEligible, normalizeUserCountries, type NormalizedUserCountries } from "./eligibility";
import { isEarlyCareerJob, isDirectorTitle, parseExperienceLevels, CANONICAL_EXPERIENCE_LEVELS, type CanonicalExperienceLevel } from "./experienceLevels";
import { detectPayPeriod, parseSalary } from "../salary/parser";
import { convertCurrency } from "../salary/fx";
import type { CandidateProfile } from "../resume/types";
import { skillKey, skillValuePart } from "./skillKey";
import { extractSkillsFromJob, skillMatchKey, MATCH_SCORE_VERSION, PREVIOUS_MATCH_SCORE_VERSION, type StandardJobScoringInput } from "../matcher/scoring";
import { statedMinExperienceYears } from "./jobFacts";
import { containsStrictDegree, isNonRoleTerm } from "./titleTerms";

export interface OnboardingAnswers {
  roles?: string[];
  experienceLevel?: "entry" | "mid" | "senior" | "lead" | "intern" | string | null;
  remotePreference?: "remote" | "hybrid" | "onsite" | "any" | string | null;
  locations?: string[];
  employmentTypes?: string[];
  categories?: string[];
  minSalary?: number | null;
  salaryCurrency?: string | null;
  country?: string | null;
  countryCode?: string | null;
  /**
   * Signals parsed from the user's onboarding resume / LinkedIn PDF
   * (public.onboarding_resume_profiles). Soft ranking boost only: never a hard filter.
   */
  resumeProfile?: ResumeRankingSignals | null;
  /**
   * Saved preferred skills. Ranking only, never a filter and never a qualifier: a small bounded bonus for exact
   * (skillKey) matches against the job's listed skills. Empty/absent scores exactly as before.
   */
  preferredSkills?: string[];
}

export interface ResumeRankingSignals {
  jobTitles?: string[];
  skills?: string[];
  preferredRoles?: string[];
  yearsOfExperience?: number | null;
}

/**
 * The four parts the page draws as tiles, each out of its own maximum (skills 35, experience 30, seniority 20, industry 15).
 * `stated` says whether the job gave enough to measure the part at all - a tile whose job side is unstated reads "not stated"
 * rather than a zero, and the number is computed over the parts that were stated.
 */
export interface JobScoreBreakdown {
  skillsScore: number;
  experienceScore: number;
  seniorityScore: number;
  industryScore: number;
  /** Tie-break only: not part of the number (owner, 14 Dec). */
  recencyScore: number;
  stated: { skills: boolean; experience: boolean; seniority: boolean; industry: boolean };
}

/**
 * Which side was silent for each unstated part, keyed by the breakdown object that produced it.
 *
 * It lives here rather than as a field on JobScoreBreakdown for one reason: the breakdown's key set is pinned by the
 * frozen-baseline equivalence test and by two guards that exist to stop a part coming back. A new key would make the
 * baseline unreachable ("update the test" there really means "delete the equivalence guarantee"), so the fact is kept
 * beside the breakdown instead of inside it. The scorer still records it at the moment it gives up on a part; nothing
 * is reconstructed downstream.
 */
const UNSTATED_SIDES = new WeakMap<object, Partial<Record<"skills" | "experience" | "seniority" | "industry", UnstatedSide>>>();

/**
 * Each part's share of the printed number, in points of the 0-99 scale, recorded beside the breakdown for the same reason
 * UNSTATED_SIDES lives here: the breakdown's key set is pinned by the equivalence test, and a new key would make that
 * baseline unreachable.
 *
 * Owner, 21 Dec, option (a): the number and the bars are one arithmetic. A part's share is its weight times how much of it
 * the posting satisfied, and the four shares add up to the score exactly, so a card whose bars are drawn from these adds
 * up to the number above them. A part the posting does not state carries the credit the mix already gives it (half the
 * reader's measured mix), which is what lets a bar show credit as credit instead of as a measurement.
 */
type PartShares = Record<"skills" | "experience" | "seniority" | "industry", number> & { role?: number };
const PART_SHARES = new WeakMap<object, PartShares>();

/** The per-part shares recorded for a breakdown this scorer produced. Empty for a breakdown from anywhere else. */
export function partSharesFor(breakdown: unknown): Partial<PartShares> {
  return (breakdown && typeof breakdown === "object" ? PART_SHARES.get(breakdown as object) : undefined) ?? {};
}

/** The sides recorded for a breakdown this scorer produced. Empty for a breakdown from anywhere else. */
export function unstatedSidesFor(breakdown: unknown): Partial<Record<"skills" | "experience" | "seniority" | "industry", UnstatedSide>> {
  return (breakdown && typeof breakdown === "object" ? UNSTATED_SIDES.get(breakdown as object) : undefined) ?? {};
}

export const PREFERRED_SKILL_POINTS = 2;
export const PREFERRED_SKILLS_MAX = 6;

/**
 * The floor of every score, in points, before any part is added.
 *
 * Owner, 14 Dec, after reading his own feed and JobRight's: a job that matches nothing of the reader's should still
 * read as a low number, not as 0 and not as the 50 the display floor used to invent. 30 is the base every row starts
 * from; the parts then move it up, and role dominates what they can do (see the total at the bottom of the scorer).
 */
export const SCORE_BASE = 30;

/** Bounded bonus: PREFERRED_SKILL_POINTS per distinct preferred key found among the job's skills, capped. */
export function scorePreferredSkills(jobSkills: unknown, preferredKeys: ReadonlySet<string>): number {
  if (preferredKeys.size === 0 || !Array.isArray(jobSkills)) return 0;
  const hit = new Set<string>();
  for (const s of jobSkills) {
    if (typeof s !== "string") continue;
    const k = skillKey(s);
    if (k && preferredKeys.has(k)) hit.add(k);
  }
  return Math.min(PREFERRED_SKILLS_MAX, hit.size * PREFERRED_SKILL_POINTS);
}

export const RESUME_TITLE_MAX = 8;
export const RESUME_SKILL_MAX = 7;
const RESUME_DESCRIPTION_SCAN_CHARS = 4000;

export function hasResumeSignals(r?: ResumeRankingSignals | null): boolean {
  if (!r) return false;
  const any = (a?: string[]) => Array.isArray(a) && a.some((x) => typeof x === "string" && x.trim().length > 0);
  return any(r.jobTitles) || any(r.skills) || any(r.preferredRoles);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whole-term, case-insensitive matcher that also works for terms like "C++", "Node.js", ".NET"; null when the
 * term is too short to match. Static keywords are compiled once at load; user-derived terms are compiled once per
 * prepared ranking call (no cross-request cache, so nothing user-derived is retained or grows).
 */
function termRegex(term: string): RegExp | null {
  const t = term.toLowerCase().trim();
  if (t.length < 2) return null;
  return new RegExp(`(^|[^a-z0-9+#.])${escapeRegExp(t)}($|[^a-z0-9+#])`, "i");
}

function termRegexes(terms: string[]): RegExp[] {
  return terms.map(termRegex).filter((r): r is RegExp => r !== null);
}

interface PreparedResume {
  roleTerms: string[];
  roleTermsLower: string[];
  tokenRes: RegExp[];
  skills: { skill: string; re: RegExp }[];
  /** Fields the resume belongs to, from its titles and its skills (same classifier the job side uses). */
  fields: Set<string>;
  /** Years of experience the parser read, or null when it read none. */
  years: number | null;
}

/** Resume terms and matchers, built once per ranking call. Null when the resume carries no signals. */
function prepareResume(resume?: ResumeRankingSignals | null): PreparedResume | null {
  if (!hasResumeSignals(resume)) return null;
  const roleTerms = [...(resume!.preferredRoles || []), ...(resume!.jobTitles || [])]
    .filter((r): r is string => typeof r === "string" && r.trim().length >= 3)
    .slice(0, 15);
  const skills: { skill: string; re: RegExp }[] = [];
  for (const s of (resume!.skills || []).slice(0, 40)) {
    // A labelled item matches on its value: "Frameworks & Libraries: React" is React (owner report, 16 Dec).
    const value = typeof s === "string" ? skillValuePart(s) : "";
    const re = value ? termRegex(value) : null;
    if (re) skills.push({ skill: value, re });
  }
  // The resume's fields: its titles decide first (the classifier is title-shaped), then its skills, so a resume
  // whose titles are generic ("Consultant") still lands in a field through its tools.
  const fields = new Set<string>();
  for (const term of roleTerms) for (const f of fieldsForTitle(term)) fields.add(f);
  // Fields keep reading the stored string, label included: on a resume with no job titles that label can be the only
  // thing putting it in a field, and dropping it there took the industry part to zero on every row (measured, 16 Dec).
  for (const raw of resume!.skills || []) {
    if (typeof raw !== "string") continue;
    for (const f of fieldsForTitle(raw)) fields.add(f);
  }
  const years = typeof resume!.yearsOfExperience === "number" && Number.isFinite(resume!.yearsOfExperience)
    ? Math.max(0, resume!.yearsOfExperience)
    : null;
  return {
    roleTerms,
    roleTermsLower: roleTerms.map((r) => r.toLowerCase().trim()),
    tokenRes: termRegexes(extractRoleTokens(roleTerms).filter((t) => t.length >= 3 && !t.includes(" "))),
    skills,
    fields,
    years,
  };
}

/**
 * Resume boost (0 - 15): title / preferred-role match (0 - 8) + skills found in the job's
 * title, skills list or description (0 - 7). Pure and deterministic.
 */
export function scoreResumeMatch(
  job: JobScoringCandidate,
  resume?: ResumeRankingSignals | null
): { score: number; reasons: string[] } {
  return scorePreparedResume(job, prepareResume(resume));
}

function scorePreparedResume(job: JobScoringCandidate, resume: PreparedResume | null): { score: number; reasons: string[] } {
  if (!resume) return { score: 0, reasons: [] };
  const reasons: string[] = [];
  const title = (job.title || "").toLowerCase();

  let titleScore = 0;
  const phraseIdx = resume.roleTermsLower.findIndex((r) => title.includes(r));
  if (phraseIdx >= 0) {
    titleScore = RESUME_TITLE_MAX;
    reasons.push(`Matches your resume title: "${resume.roleTerms[phraseIdx]}"`);
  } else {
    const hits = resume.tokenRes.filter((re) => re.test(title)).length;
    if (hits >= 2) titleScore = 6;
    else if (hits === 1) titleScore = 3;
    if (titleScore > 0) reasons.push("Similar to roles on your resume");
  }

  const jobSkills = Array.isArray(job.skills) ? job.skills.filter((s: unknown) => typeof s === "string").join(" | ") : "";
  const description = typeof job.description === "string" ? job.description.slice(0, RESUME_DESCRIPTION_SCAN_CHARS) : "";
  const haystack = `${title} | ${jobSkills} | ${description}`.toLowerCase();
  const matched: string[] = [];
  for (const { skill, re } of resume.skills) {
    if (re.test(haystack)) matched.push(skill);
  }
  const skillScore = Math.min(RESUME_SKILL_MAX, matched.length * 2);
  if (matched.length > 0) reasons.push(`Matches your resume skills: ${matched.slice(0, 3).join(", ")}`);

  return { score: Math.min(RESUME_TITLE_MAX + RESUME_SKILL_MAX, titleScore + skillScore), reasons };
}

// =============================================================================
// RESUME FIT (owner, 14 Dec, second shape)
//
// He rejected the first shape on the live page: the tiles were Role / Job type / Location, i.e. the saved preference filters, and he
// asked for JobRight's four - "resume se uthaoo jobright jese lagao". JobRight's own match page compares the resume against each
// job's requirements on skills, experience, seniority and industry background, and its insights view shows those four.
//
// So the score is four questions about the resume against the job, and each one is a different question rather than the same signal
// twice (main's instruction, 18:09):
//   1. Skills (0-35)     - resume skills vs the job's listed skills, else title + description ("found in the posting").
//   2. Experience (0-30) - the years the job asks for vs the years the resume states. One-sided: meeting or beating
//                          the requirement is full credit and only a shortfall is penalised. The requirement is read from
//                          the same source that draws the card's years chip, so a job that states no years leaves the part
//                          unstated instead of being scored against an assumed one.
//   3. Seniority (0-20)  - the level the resume's own titles imply vs the level the job's title implies. Different from years: a
//                          staff-titled resume against a mid-titled job scores badly here even when the years line up.
//   4. Industry (0-15)   - derived: the repo's field classifier over the resume's titles and skills, against the job's category and
//                          title. Labelled derived, never presented as something the resume stated.
//
// Location, job type and saved preferred skills are NOT in this number any more. They stay as feed filters. Recency is not in it
// either: it is the ordering tie-break inside equal scores.
//
// A part the job does not state is reported as not stated, not scored as a zero: the number is computed over the parts that exist
// and the breakdown carries which ones those were, so a job that says nothing about level cannot be quietly marked down for it.
// =============================================================================

export const SCORE_PART_MAX = { skills: 35, experience: 30, seniority: 20, industry: 15, role: 10 } as const;

/**
 * What a row that states nothing in any scored dimension earns from the one thing it does say: its title names the
 * role the reader asked for. 0.25 puts such a row around 25 raw - above the zero it had, below every stated stretch
 * (the smallest stated step in the mix is worth more), and below the 35 display floor, so the number a reader sees for
 * these rows does not move. What moves is the ORDER and the fact that they are no longer reported as a minimum.
 */
export const ROLE_ONLY_CREDIT = 0.25;

/** How many years short of the requirement it takes to reach 0 on the experience part. Same ramp the symmetric rule
 *  used on either side of the midpoint, kept so a shortfall still costs what it cost before. */
const SHORTFALL_RAMP_YEARS = 6;
/**
 * What each part carries in the number.
 *
 * Owner, 15 Dec: the number has to separate two jobs, so skills carry the most of it - the one part that compares the
 * resume against this posting's own text rather than a label both sides happen to share. Experience, seniority and
 * industry still move the number, but no row reaches the ceiling on them alone.
 */
export const SCORE_PART_WEIGHTS = { skills: 0.45, experience: 0.25, seniority: 0.18, industry: 0.12 } as const;

/**
 * What a part nobody could measure is worth: the job stayed silent, the resume did not say, or the reader's plan hid the
 * input. Not zero (the job may match perfectly) and not one (nobody measured it), so it is credited at half and stays in
 * the denominator. This is what stops a row from printing 99 because the parts that were measurable all passed.
 */
export const STRIPPED_PART_CREDIT = 0.5;

/**
 * How many skills a posting must name before its list counts as evidence of fit.
 *
 * Why three, not two: one skill is a tag, two is a coincidence, three is the point where "how many of these do I
 * have" starts to answer something. Below it the list is not a measurement of fit, so the part is unstated and takes
 * the same half credit every unmeasured part takes - it is not a fraction of a denominator that was never a
 * measurement. Scaling the denominator instead (hit / max(size, 3)) would still let a one-skill posting earn a third
 * of the part for one hit, and it explains worse: "we did not measure this" is a sentence a reader can hold.
 *
 * Measured 21 Dec 2026, 2,000-row pool, one reader: 71 of the 88 rows that stated a skills list named one or two
 * skills, and a one-skill posting that names a skill the reader has scored a full 35 of 35. Combined with a
 * satisfied industry part and unstated experience and seniority, that is raw 77.72 - the value that printed 85 and
 * "STRONG MATCH" on five unrelated roles.
 */
export const SKILLS_EVIDENCE_MIN = 3;

/** Which side of the comparison did not say enough for a part to be measured. "plan" = the entitlement hid the input. */
export type UnstatedSide = "job" | "resume" | "plan";

/** What the caller was allowed to show the scorer. Not a preference: it changes what exists, not what is wanted. */
export interface ScoreOptions {
  /** True when the caller stripped paid inputs (description, skills, salary) before scoring, as the Free lane does. */
  paidInputsStripped?: boolean;
  /**
   * Which scorer to run. Absent means the current one (MATCH_SCORE_VERSION). 15 exists so the same row can be scored
   * by the scorer it replaces as well, for the shadow line below - not for a response path.
   */
  scorerVersion?: 15 | 16 | 17 | 18 | 19;
  /** The request's shadow sample, when this row is one of the rows it sampled. Absent on every other call. */
  shadow?: ScoreShadow;
  /** This row's position in the request's rows, which is what the shadow samples on. */
  shadowIndex?: number;
}

/** How many rows a request may shadow. Bounded because the shadow is a second scorer run for the rows it touches. */
export const SHADOW_SAMPLE_CAP = 40;

export interface ScoreShadowSummary { sampled: number; changed: number; meanDelta: number; maxDelta: number }

/**
 * One request's shadow sample: up to SHADOW_SAMPLE_CAP rows, evenly spread over the request's rows rather than taken
 * from the head, so the sample describes the page instead of its first card.
 */
export interface ScoreShadow {
  takes(index: number): boolean;
  record(current: number, previous: number): void;
  summary(): ScoreShadowSummary;
}

export function createScoreShadow(total: number, cap: number = SHADOW_SAMPLE_CAP): ScoreShadow {
  const n = Math.max(0, Math.min(cap, total));
  const step = n > 0 ? total / n : 1;
  const chosen = new Set<number>();
  for (let k = 0; k < n; k++) chosen.add(Math.min(total - 1, Math.floor(k * step)));
  let sampled = 0;
  let changed = 0;
  let sum = 0;
  let max = 0;
  return {
    takes: (index) => Number.isInteger(index) && chosen.has(index),
    record: (current, previous) => {
      const delta = Math.abs(current - previous);
      sampled += 1;
      sum += delta;
      if (delta > 0) changed += 1;
      if (delta > max) max = delta;
    },
    summary: () => ({ sampled, changed, meanDelta: sampled > 0 ? sum / sampled : 0, maxDelta: max }),
  };
}

/** The one line a request writes about the version pair: the distribution, not just the drift. */
export function logScoreShadow(summary: ScoreShadowSummary, requestKey: string): string {
  const line =
    `[ScoreVersion] request=${requestKey} sampled=${summary.sampled} changed=${summary.changed} ` +
    `meanDelta=${summary.meanDelta.toFixed(2)} maxDelta=${summary.maxDelta.toFixed(2)}`;
  console.log(line);
  return line;
}

/** One part of the number: points out of its own maximum, whether the job stated enough to measure it, and why. */
export interface ResumePartResult {
  points: number;
  stated: boolean;
  reason?: string;
  /**
   * Set only when the part is unstated: which side was silent. The scorer knows this at the moment it gives up, so it
   * says it here instead of leaving the page to reconstruct it from what the row happens to carry. A reader told
   * "not stated by your resume" on a job that did state one is being told something false about their own resume.
   */
  missing?: UnstatedSide;
}

const notStated = (reason: string, missing: UnstatedSide): ResumePartResult => ({ points: 0, stated: false, reason, missing });

/**
 * The job's level, 0 entry / 1 mid / 2 senior / 3 staff-lead / 4 director, or null when the job says nothing.
 *
 * jobs.seniority is the ingest's own label and it is a real statement when it is one of the six known values; "unknown" is not.
 * The title is the fallback. A title with no level word ("Social Media Executive") answers null rather than being assumed to be
 * mid: assuming a level is exactly the invented number this shape exists to avoid.
 */
export function jobLevel(job: JobScoringCandidate): { level: number | null; source: "seniority" | "title" | null } {
  const raw = typeof job.seniority === "string" ? job.seniority.toLowerCase().trim() : "";
  const fromLabel: Record<string, number> = { entry: 0, mid: 1, senior: 2, staff: 3, lead: 3, director: 4 };
  if (raw in fromLabel) return { level: fromLabel[raw], source: "seniority" };
  const level = levelFromTitle(job.title);
  return level === null ? { level: null, source: null } : { level, source: "title" };
}

/**
 * The words that are a level only when they are attached to a role, and the ones that are a different job entirely.
 *
 * 7.2 case 5, measured on the live scorer: "Staff Nurse" read as staff/lead, "Account Manager" and "Product Manager"
 * read as lead, "Executive Assistant to the CEO" read as director, and "Engineer II" / "Engineer III" read as no level
 * at all. Each is one word doing two jobs. "Staff" is a seniority in engineering and a job in a hospital. "Manager"
 * runs a team in engineering and is an individual contributor in product and in accounts. "Lead" is a level before a
 * role and an adjective in "lead generation". "CEO" is a level when it is the job and not the person an assistant
 * supports. So the level word has to point at a role noun, and a support title is read without its executive clause.
 */
const ROLE_NOUNS = new Set([
  "engineer", "engineering", "developer", "development", "software", "programmer", "scientist", "architect",
  "designer", "analyst", "consultant", "technician", "sre", "devops", "qa", "data", "ml", "platform", "security",
  "technical", "technology", "infrastructure", "machine",
]);
/** Functions whose manager runs people. "Product" and "account" are absent on purpose (7.2 case 5). */
const MANAGED_FUNCTIONS = new Set([
  "engineering", "software", "development", "platform", "infrastructure", "it", "technology", "security",
  "operations", "sales", "marketing", "finance", "hr", "people", "project", "program", "delivery", "quality",
  "data", "analytics", "support", "talent",
]);
/** Teams a "lead" can lead. "Generation" is absent: a Lead Generation Specialist does not lead anyone (7.2 case 5). */
const LEAD_TEAMS = new Set([
  "team", "tech", "technical", "engineering", "development", "design", "sales", "marketing", "data", "qa",
  "quality", "product", "project", "program", "platform",
]);
/** Titles that support someone else: a level word after one of these names that person, not this job. */
const SUPPORT_TITLE = /\b(assistant|administrator|coordinator|secretary|receptionist)\b/;
/** The roman and arabic numerals titles use for a level, and the level each one states. */
const LEVEL_NUMERAL: Record<string, number> = { i: 0, ii: 1, iii: 2, iv: 3, v: 4, "1": 0, "2": 1, "3": 2, "4": 3, "5": 4 };

/** The level a title states, or null when it states none. No default: an unstated level is unstated. */
export function levelFromTitle(title?: string | null): number | null {
  let t = (title || "").toLowerCase().trim();
  if (!t) return null;
  // "Executive Assistant to the CEO": the clause names the person this role supports, so its level word is not this
  // job's level. Dropped before anything is read (7.2 case 5).
  t = t
    .replace(/\b(?:to|for|of|supporting)\s+(?:the\s+)?(?:ceo|cfo|cto|coo|cio|president|owner|founder|director|vp|vice president)\b.*$/, "")
    .trim();
  const support = SUPPORT_TITLE.test(t);
  const words = t.replace(/[^a-z0-9+#.\s-]/g, " ").split(/[\s-]+/).filter(Boolean);

  if (!support) {
    if (/\b(director|vp|vice president|chief|cto|ceo|cfo|coo|cio)\b/.test(t) || /\bhead of\b/.test(t)) return 4;
    if (/\b(principal|architect)\b/.test(t)) return 3;
  }
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = i > 0 ? words[i - 1] : "";
    if (w === "manager" || w === "management") {
      if (MANAGED_FUNCTIONS.has(prev)) return 3;
    } else if (w === "staff" || w === "lead") {
      // The role noun can sit a word or two later: "Staff Frontend Engineer" is staff-level, "Staff Nurse" names no
      // role noun at all and is not a level. "Lead Generation Specialist" names none either, because "specialist" is
      // not a role noun here: the word that follows "lead" is what it modifies, and it modifies "generation".
      const soon = words.slice(i + 1, i + 4).some((x) => ROLE_NOUNS.has(x));
      if (soon || (w === "lead" && LEAD_TEAMS.has(prev))) return 3;
    }
  }
  if (/\b(senior|sr\.?)\b/.test(t)) return 2;
  if (/\b(junior|jr\.?|intern|internship|entry|graduate|trainee|fresher)\b/.test(t)) return 0;
  // A numeral states a level only next to a role: "Engineer II" is mid, "Engineer III" is senior, and a bare number in
  // a title ("Level 2 Support") is not read on its own.
  const numeral = words.find((w) => w in LEVEL_NUMERAL);
  if (numeral && words.some((w) => ROLE_NOUNS.has(w))) return LEVEL_NUMERAL[numeral];
  return null;
}

/** The level rules as 15 read them: the scorer the current one replaces, kept reachable for the shadow line only. */
export function levelFromTitleV15(title?: string | null): number | null {
  const t = (title || "").toLowerCase();
  if (!t) return null;
  if (/\b(director|vp|vice president|chief|cto|ceo|cfo|head of|head of engineering)\b/.test(t)) return 4;
  if (/\b(manager|lead|staff|principal|architect)\b/.test(t)) return 3;
  if (/\b(senior|sr\.?)\b/.test(t)) return 2;
  if (/\b(junior|jr\.?|intern|internship|entry|graduate|trainee|fresher)\b/.test(t)) return 0;
  return null;
}

/** resumeTitleLevel as 15 read it: titles only, no years fallback (7.2 case 4). */
export function resumeTitleLevelV15(resume: PreparedResume | null): number | null {
  if (!resume || resume.roleTerms.length === 0) return null;
  let best: number | null = null;
  for (const term of resume.roleTerms) {
    const level = levelFromTitleV15(term);
    if (level !== null && (best === null || level > best)) best = level;
  }
  return best;
}

/**
 * The level a resume's years imply, when none of its titles states one (7.2 case 4).
 *
 * The bands are yearsForLevel's own midpoints (0.5, 3, 6, 9, 13) read backwards, so the two directions cannot disagree
 * about what a level means. Without this, a reader with 0.5 years and a generic title ("Software Engineer") had no
 * level at all, the seniority part went unstated for them, and Junior, Senior, Staff and Director postings all scored
 * the same.
 */
export function levelFromYears(years: number): number | null {
  if (!Number.isFinite(years) || years < 0) return null;
  if (years < 1.75) return 0;
  if (years < 4.5) return 1;
  if (years < 7.5) return 2;
  if (years < 11) return 3;
  return 4;
}

/**
 * The level a resume implies: the highest level any of its titles states, else the level its years imply.
 *
 * 7.2 case 4: with no level word in any title the reader had no level at all, so the seniority part was unstated for
 * them and Junior, Senior, Staff and Director postings scored the same - the newest simply won. Years are the level a
 * resume states without saying it. A resume that states neither still has none.
 */
export function resumeTitleLevel(resume: PreparedResume | null): number | null {
  if (!resume) return null;
  let best: number | null = null;
  for (const term of resume.roleTerms) {
    const level = levelFromTitle(term);
    if (level !== null && (best === null || level > best)) best = level;
  }
  if (best !== null) return best;
  return resume.years === null ? null : levelFromYears(resume.years);
}

/** The years a level implies, as the midpoint of its usual band. */
export function yearsForLevel(level: number): number {
  return [0.5, 3, 6, 9, 13][Math.min(4, Math.max(0, level))];
}

const LEVEL_WORD = ["entry-level", "mid-level", "senior-level", "staff/lead-level", "director-level"];

/**
 * How much of the seniority part a level gap earns (owner, 22 Dec 2026, option 2 of the two put to him on 15 Dec).
 *
 * The part is a 0-100 scale of its own: the reader's own level is 100 and two levels above it is 50 - "Seniority 0-100
 * pe - match 100, do level upar 50". The banded shape he rejected (10-20% of the part whatever the gap) made a level
 * mismatch worth about half a point of the printed number, so a Director posting and a Senior match scored the same.
 *
 * A stretch is 100 at the same level, 60 one above, 50 two above, 40 three, 30 four - the shape is in
 * seniorityFraction. A job BELOW the reader's level keeps the decay it already had, 1/(1+0.8*|gap|): the owner asked
 * for the stretch side only, so the side below the reader is left exactly as it was.
 *
 * He chose this knowing it moves adjacent-level rows UP relative to the curve it replaces (which put a two-level
 * stretch at 29): the relax is the change, not a side effect.
 */
export const SENIORITY_FIRST_STEP_COST = 0.4;
export const SENIORITY_PER_LEVEL_COST = 0.1;
export const SENIORITY_OVERQUALIFIED_COST = 0.8;
export function seniorityFraction(gap: number): number {
  if (gap === 0) return 1;
  // A stretch: the first level above the reader costs 40 points and each further level 10, so one up is 60, two up is
  // the 50 he named, three 40, four 30. The first step is the expensive one on purpose - it is the step that changes
  // what the job is - and it is also what keeps a stated one-level stretch from out-earning a row whose level nobody
  // stated: silence is credited at half of the measured mix, so 0.6 stays above it where 0.667 was close enough to
  // flip a 68-point row by half a point (recommendationSeniority.test.ts, 22 Dec).
  if (gap > 0) return Math.max(0.1, 0.7 - SENIORITY_PER_LEVEL_COST * gap);
  // Above the posting: unchanged by this change, which is about the stretch side only.
  return 1 / (1 + SENIORITY_OVERQUALIFIED_COST * Math.abs(gap));
}

/**
 * The skills a row evidences, in the order the score trusts them (row 2, 20 Dec 2026).
 *
 * 1. A lean row's `evidencedSkills` - derived once at ingest from the full body by deriveScoringInputs, which calls
 *    extractSkillsFromJob with exactly the fields below. This is the write-time input, and it is authoritative only for
 *    an explicit lean row, the same rule scoring.ts already applies to the browser fit path.
 * 2. Else, a row that carries its body derives the same set with the same function, so the Tracker's search read and a
 *    lean feed row score identically.
 * 3. Else nothing: the caller keeps the title + description fallback it had.
 *
 * Why this exists: the server scorer read `job.skills` and the raw description only, so `evidencedSkills` - the whole
 * reason jobs.scoring_inputs is derived at ingest - was invisible to it. That is why RECOMMENDED_LEAN_SCORING_INPUTS has
 * never been safe to flip: a lean row clears the description, and without this the scorer would have lost the skills with
 * it. extractSkillsFromJob not being called from here is the root of row 2, not a missing query.
 */
function evidencedSkillSet(job: JobScoringCandidate, scorerVersion: 15 | 16 | 17 | 18 | 19 = 16): string[] {
  const clean = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((s): s is string => typeof s === "string" && s.trim().length > 0) : [];
  if (job.lean === true && Array.isArray(job.evidencedSkills)) return clean(job.evidencedSkills);
  const description = typeof job.description === "string" ? job.description : "";
  // A row with no description is not a row without evidence (owner decision, 25 Dec 2026: "whatever description we
  // have, use it to show score and category; whatever is happening will get added gradually"). This used to return an
  // empty array here, which made a missing description a reason to skip the skills part of the score entirely - the
  // one thing the owner ruled out. The title is text like any other and the extractor already reads it, so the row is
  // scored from what it carries and improves on its own when enrichment fills the body in.
  try {
    return clean(extractSkillsFromJob({
      title: job.title,
      description,
      skills: job.skills,
      category: job.category,
    } as StandardJobScoringInput, { legacyBoundaries: scorerVersion === 15 }));
  } catch {
    // A row shape that throws on read is a row with no evidence, never an error card (same guard as the skills read).
    return [];
  }
}

/** 1. Skills: resume skills vs the job's listed skills, else the skills the posting evidences, else a mention in the
 *  title/description. */
function resumeSkillsPart(job: JobScoringCandidate, resume: PreparedResume | null, scorerVersion: 15 | 16 | 17 | 18 | 19 = 16): ResumePartResult {
  // 15 compared skillKey only, which is why ReactJS covered none of React (7.2 case 1).
  const matchKey = scorerVersion === 15 ? skillKey : skillMatchKey;
  if (!resume || resume.skills.length === 0) {
    return notStated("No skills were found in your resume, so skills cannot be compared", "resume");
  }
  const max = SCORE_PART_MAX.skills;
  // A row shape that throws on read must not turn a feed into an error card (owner rule, and the search route already
  // guards its exclusion filter the same way). The score reads skills on every lane now, so the read is guarded here.
  let jobSkills: string[] = [];
  try {
    jobSkills = Array.isArray(job.skills)
      ? job.skills.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    jobSkills = [];
  }
  if (jobSkills.length > 0) {
    // Too short a list is not evidence of fit (see SKILLS_EVIDENCE_MIN): a posting that names one skill the reader
    // happens to have would otherwise score the whole part. Unstated, not scaled - the half credit the mix gives an
    // unmeasured part is the honest answer, and it is the same answer for every reader on that posting.
    // (the cutoff that used to stand here returned notStated for a list shorter than SKILLS_EVIDENCE_MIN, which made
    // every thin posting score exactly what a silent one scores - see the denominator floor below)
    // Compared by skillMatchKey, so ReactJS and React are one skill here (7.2 case 1). The saved-exclusion filter
    // keeps reading skillKey: that key is mirrored in SQL, and merging aliases there would hide more jobs than the
    // reader excluded.
    const listed = new Set(jobSkills.map((x) => matchKey(x)).filter(Boolean));
    // s.skill already holds the value part, so "Frameworks & Libraries: React" is compared as React here too.
    const resumeKeys = new Set(resume.skills.map((s) => matchKey(s.skill)).filter(Boolean));
    let hit = 0;
    for (const k of listed) if (resumeKeys.has(k)) hit++;
    if (listed.size === 0) return notStated("This job lists no skills, so skills cannot be compared", "job");
    // The plain coverage ratio (owner, 15 Dec). The 1.5 boost that used to sit here meant two thirds coverage scored the
    // same as all of it, which is a second plateau at the top of the range - the exact thing this change exists to remove.
    // 7.2 case 3, second pass (owner, 24 Dec): SKILLS_EVIDENCE_MIN is a floor on the DENOMINATOR, not a cutoff on the
    // list. A posting that names one or two skills has not said nothing - it has said one or two things - so the part
    // is measured on what it names, against at least three: 1 of 1 earns a third of the part, 2 of 2 earns two thirds,
    // which is above the zero a posting that names nothing earns and below a posting that names three the reader has.
    // The cutoff made every thin posting score exactly the silent row (33.17 for 0 listed, 1 of 1, 2 of 2 and 1 of 2
    // alike), which is the conflation of thin and silent rather than the rule about silence.
    const thin = listed.size < SKILLS_EVIDENCE_MIN;
    // 15 is the scorer this one replaces, kept reachable only so the same row can be scored both ways for the shadow
    // line: it has to reproduce 15, cutoff included, or the shadow compares 16 with something that is not 15.
    if (thin && scorerVersion === 15) {
      return notStated(
        `This job lists only ${listed.size} skill${listed.size === 1 ? "" : "s"}, too few to measure a match`,
        "job"
      );
    }
    const points = max * (hit / Math.max(listed.size, SKILLS_EVIDENCE_MIN));
    return {
      points,
      stated: true,
      reason: hit > 0
        ? `Your resume covers ${hit} of this job's ${listed.size} listed skills${thin ? ` (a list this short is measured against ${SKILLS_EVIDENCE_MIN})` : ""}`
        : "None of this job's listed skills appear on your resume",
    };
  }
  // Row 2 (20 Dec 2026): one job printed one number on the Tracker and another on its card, because the two routes hand
  // the scorer different text for the same row. /api/jobs/search resolves the posting body out of job_descriptions before
  // it scores; /api/jobs/recommended, /api/jobs/pro and /api/jobs/top10 score jobs.description, which is null on 95.8% of
  // active rows (scripts/backfill-scoring-inputs.ts). 62% of the newest 600 rows list no skills of their own, so for most
  // of the corpus this part is the only thing that separates two jobs - and one path was measuring it against nothing.
  //
  // The evidence set is what every path can agree on: a lean row carries it (evidencedSkills, derived at ingest by
  // deriveScoringInputs -> extractSkillsFromJob), and a row that carries its body derives it with that same function. One
  // row, one evidence set, one number, whichever route answered. The listed-skills branch above still wins when the row
  // states its own list, so a row that always agreed is untouched.
  const evidenced = evidencedSkillSet(job, scorerVersion);
  if (evidenced.length > 0) {
    const evidencedKeys = new Set(evidenced.map((s) => matchKey(s)).filter(Boolean));
    const matched = resume.skills.filter((s) => evidencedKeys.has(matchKey(s.skill))).map((s) => s.skill);
    // Owner decision, 20 Dec 2026: a part is either stated for every candidate on this job or unstated for every one.
    // It used to split by candidate - a reader whose skills the posting named got a stated 4.375 of 35, while a reader
    // whose skills it did not name got the stripped credit (0.5 of a 45% part, 22.5 points). A positive signal scored
    // BELOW silence: measured on one posting, a reader with React showed 57.10 and a reader with only Vue showed 73.43.
    // So a job that evidences skills states this part for everyone, and a candidate who matches none of them gets the
    // zero the listed-skills branch already gives. Only a job that evidences nothing leaves the part unstated.
    return {
      points: matched.length === 0 ? 0 : Math.min(max, matched.length * (max / 8)),
      stated: true,
      reason:
        matched.length === 0
          ? "This posting names skills, and none of them appear on your resume"
          : `Found in the posting: ${matched.slice(0, 3).join(", ")} (the job lists no skills of its own)`,
    };
  }
  // No evidence anywhere: the posting names no skill in its own list or in its text, so it says the same thing to every
  // candidate and the part is unstated for all of them. This used to be a second scan of the title and description for
  // the reader's own skill names, which made the part stated for the candidates whose skills appeared and unstated for
  // the rest - the same split, one layer down. The scan is gone: the evidence set is derived by extractSkillsFromJob,
  // which reads the same title and description, so what it does not find the job does not state.
  return notStated("This job lists no skills and its text names none, so skills cannot be compared", "job");
}

/**
 * 2. Experience: the years the job asks for, against the years the resume states.
 *
 * One-sided on purpose. Meeting or beating the requirement is full credit; only a shortfall costs anything, and it
 * costs on the same 6-year ramp the symmetric rule used below the midpoint. Being above the job's level is the
 * seniority part's question, not this one's.
 *
 * The symmetric rule this replaces compared the resume to the midpoint of the job's LEVEL, so on a measured account it
 * zeroed the tile for a reader who was simply more experienced than the posting asked for (12.6 years against a
 * senior midpoint of 6), and it did that on rows whose own years chip read "0+ years" - the label for a job that
 * states none. Two surfaces disagreeing about whether the job stated a requirement is worse than either answer alone,
 * so the requirement now comes from experienceFact, the same function behind the chip, and a job that states no years
 * leaves the part unstated.
 */
function resumeExperiencePart(job: JobScoringCandidate, resume: PreparedResume | null): ResumePartResult {
  if (!resume || resume.years === null) {
    return notStated("Your resume did not state how many years of experience you have", "resume");
  }
  const required = statedMinExperienceYears(job);
  if (required === null) {
    return notStated("This job does not state how many years of experience it wants", "job");
  }
  const shortfall = required - resume.years;
  const points = shortfall <= 0
    ? SCORE_PART_MAX.experience
    : SCORE_PART_MAX.experience * Math.max(0, 1 - shortfall / SHORTFALL_RAMP_YEARS);
  const reason = points === SCORE_PART_MAX.experience
    ? resume.years > required
      ? `Your ${resume.years} years is more than the ${required} this job asks for`
      : `Your ${resume.years} years meets the ${required} this job asks for`
    : `This job asks for ${required} years; your resume states ${resume.years}`;
  return { points, stated: true, reason };
}

/** 3. Seniority: the level your resume's titles imply vs the level this job's title implies. */
function resumeSeniorityPart(job: JobScoringCandidate, resume: PreparedResume | null, scorerVersion: 15 | 16 | 17 | 18 | 19 = 16): ResumePartResult {
  const mine = scorerVersion === 15 ? resumeTitleLevelV15(resume) : resumeTitleLevel(resume);
  if (mine === null) {
    return notStated("Your resume's titles do not state a level", "resume");
  }
  const theirs = scorerVersion === 15 ? levelFromTitleV15(job.title) : levelFromTitle(job.title);
  if (theirs === null) {
    return notStated("This job's title does not state a level", "job");
  }
  const gap = theirs - mine;
  // Continuous decay, not the hand-picked buckets (20/12/5/8/3/0) this used to return: five levels crossed with five gave
  // nine possible values, so every reader with the same title got the same one. The curve itself is seniorityFraction's
  // (owner, 22 Dec): one function, so the tile and the sentence under it cannot disagree about a level gap.
  const points = SCORE_PART_MAX.seniority * seniorityFraction(gap);
  const reason = gap === 0
    ? `Your titles are ${LEVEL_WORD[mine]}, the same level as this job`
    : gap > 0
      ? `This job is ${LEVEL_WORD[theirs]}; your titles are ${LEVEL_WORD[mine]} - a stretch`
      : `This job is ${LEVEL_WORD[theirs]}; your titles are ${LEVEL_WORD[mine]} - above this level`;
  return { points, stated: true, reason };
}

/** 4. Industry: the field your resume falls into vs the job's category and title. Derived, and said to be. */
function resumeIndustryPart(job: JobScoringCandidate, resume: PreparedResume | null): ResumePartResult {
  if (!resume || resume.fields.size === 0) {
    return notStated("No field could be read from your resume's titles or skills", "resume");
  }
  const titleFields = fieldsForTitle(job.title);
  const categoryField = fieldForCategory(job.category);
  if (titleFields.size === 0 && !categoryField) {
    return notStated("This job does not state a category, and its title names no field", "job");
  }
  // Continuous on purpose (owner, 15 Dec): the old 15 / 10 / 0 made every same-category posting identical here. The part
  // is the share of the fields this job names that the resume also falls into.
  const jobFields = new Set<string>(Array.from(titleFields));
  if (categoryField) jobFields.add(categoryField);
  const matchedFields = Array.from(jobFields).filter((f) => resume.fields.has(f));
  const points = SCORE_PART_MAX.industry * (matchedFields.length / jobFields.size);
  if (matchedFields.length > 0) {
    return { points, stated: true, reason: `Same field as your resume: ${matchedFields[0]} (derived from your titles and skills)` };
  }
  return { points: 0, stated: true, reason: "A different field from your resume" };
}

/**
 * Role/title match, measured rather than vetoed (24 Dec 2026).
 *
 * Title match was already computed but only as a veto - `isRelevantPrepared` decides whether a row is offered, and
 * `seniorityFactor` can zero one for being far above the reader's level, and neither can ever ADD a point. Measured on
 * production: 171,272 active rows (21.55%) state nothing in any of the four scored dimensions, and 310 of the newest
 * 1,000 (31.0%) do. For those rows the reader's clearest signal about the job - its title - was worth nothing.
 *
 * Full or zero, and only used where nothing else is measurable (see the `statedWeight === 0` branch). Field membership
 * is already the industry part's job; a half-credit variant that scored it twice inverted `7.2 case 4`, which is why
 * this asks one question: does the title name a role the reader asked for.
 */
function resumeRolePart(job: JobScoringCandidate, p: PreparedAnswers): ResumePartResult {
  const profile = p.relevance;
  if (!profile || profile.termRes.length === 0) {
    return notStated("No target role could be read from your answers", "resume");
  }
  const title = (job.title || "").toLowerCase().trim();
  if (!title) return notStated("This job has no title", "job");
  if (profile.termRes.some((re) => re.test(title))) {
    return { points: SCORE_PART_MAX.role, stated: true, reason: "The title names a role you asked for" };
  }
  return { points: 0, stated: true, reason: "A different role from the ones you asked for" };
}

// =============================================================================
// RELEVANCE GATE
// A job is only recommended when its title or field overlaps the user's target role, field or
// skills, whatever its numeric score (location/seniority/recency alone never qualify a job).
// =============================================================================

/** Title keywords per field. Used to classify job titles and user roles, and as SQL pre-filter terms. */
export const FIELD_TITLE_KEYWORDS: Record<string, string[]> = {
  engineering: [
    // Named languages, frameworks, platforms, tools and disciplines, so a resume that lists its work rather than a job
    // title still lands in a field (owner report, 16 Dec: 3 of 64 skill strings on two live resumes mapped to a field,
    // and a resume with 28 skills was in "engineering" only because a heading said "DevOps").
    // Matched on word boundaries by termRegex, so "go" is NOT here ("Go To Market Manager" would read as engineering)
    // and "git" does not fire inside "github"; each plural and dotted form is its own entry because the boundary is exact.
    "javascript", "typescript", "python", "java", "golang", "c#", "kotlin", "react", "angular", "next.js", "node.js",
    "express", "express.js", "fastapi", "django", "flask", "spring boot", "bootstrap", "tailwind css", "html", "html5",
    "css", "css3", "rest api", "rest apis", "api design", "microservices", "system design", "ci/cd", "github actions",
    "gitlab ci", "docker", "kubernetes", "aws", "azure", "gcp", "google cloud", "linux", "git", "github", "gitlab",
    "playwright", "cypress", "unit testing", "postman", "oauth", "sqlite", "chromadb",
    "software", "developer", "backend", "back-end", "back end", "frontend", "front-end", "front end",
    "full stack", "full-stack", "fullstack", "programmer", "sde", "swe", "devops", "sre", "site reliability",
    "platform engineer", "infrastructure engineer", "cloud engineer", "mobile engineer", "ios", "android",
    "qa engineer", "sdet", "test engineer", "automation engineer", "web developer", "firmware", "embedded",
    "security engineer", "application engineer", "software architect",
    "engineering manager", "member of technical staff",
  ],
  data: [
    "computer vision",
    "data scientist", "data analyst", "data engineer", "analytics", "business intelligence", "bi analyst",
    "bi developer", "machine learning", "ml engineer", "ai engineer", "data science", "statistician",
  ],
  design: ["figma", "designer", "ux", "user experience", "product design", "graphic design", "visual design", "interaction design"],
  product: ["product manager", "product owner", "product lead"],
  // 13 Dec: same split as the classifier and related titles. A program manager being matched to product roles by name
  // was right when they were the same category and is wrong since ffbf210.
  "program-management": ["program manager", "project manager", "technical program", "tpm", "scrum master", "delivery manager", "pmo",
    "project coordinator", "project lead", "program lead", "delivery lead", "project planner", "release train engineer"],
  marketing: [
    "marketing", "marketer", "growth", "seo", "sem", "content", "brand", "social media", "communications", "copywriter",
    "demand generation", "campaign", "public relations", "community manager",
  ],
  // Owner, 14 Dec: the phrase forms name sales roles ("account executive", "account manager", "account director",
  // "key accounts"); bare "accounts" does not, and it is what made "Senior Manager, Key Accounts" and "Accounts
  // Payable" read as a sales reader's own field.
  sales: ["sales", "account executive", "account manager", "account director", "key accounts", "business development", "sdr", "bdr", "partnerships"],
  // Role nouns only: "financial" / "finance" alone are domain words ("Account Executive - Financial Services")
  finance: [
    "financial analyst", "finance analyst", "finance manager", "finance director", "head of finance", "finance business partner",
    "strategic finance", "financial planning", "financial controller", "financial reporting", "corporate finance",
    "accountant", "accounting", "controller", "fp&a", "auditor", "audit", "tax", "treasury", "bookkeeper", "payroll",
    "credit analyst", "risk analyst", "investment analyst", "actuary", "actuarial", "accounts payable", "accounts receivable",
    // Bare "accounts" is accounting, not sales: without it, "Senior Manager, Key Accounts" and "Accounts Executive - US
    // Accounting" carried no field at all and the role term scored them on the shared word.
    "accounts", "cfo",
  ],
  legal: ["legal", "counsel", "attorney", "lawyer", "paralegal", "compliance", "contracts", "solicitor"],
  hr: ["recruiter", "recruiting", "talent acquisition", "human resources", "hr", "people operations", "people partner", "hrbp"],
  operations: ["operations", "logistics", "supply chain", "procurement"],
  support: ["customer support", "customer success", "support specialist", "help desk", "helpdesk", "technical support", "customer service", "support engineer"],
  healthcare: ["nurse", "clinical", "physician", "medical", "healthcare", "pharmacist", "therapist"],
  admin: ["executive assistant", "administrative assistant", "personal assistant", "receptionist", "office manager", "office coordinator"],
};

/**
 * Role nouns that decide the field on their own, whatever domain words follow: "Account Executive -
 * Financial Services" is a sales role, "Executive Assistant, Marketing" an admin role.
 */
const EXCLUSIVE_FIELD_KEYWORDS: Record<string, string[]> = {
  admin: FIELD_TITLE_KEYWORDS.admin,
  sales: [
    "account executive", "sales development", "business development", "sdr", "bdr", "account manager", "sales representative",
    "presales", "pre-sales", "sales engineer", "solution engineer", "solutions engineer",
  ],
  hr: ["recruiter", "talent acquisition"],
  engineering: [
    "software engineer", "software developer", "software development engineer", "backend engineer", "back-end engineer",
    "frontend engineer", "front-end engineer", "full stack engineer", "full-stack engineer", "fullstack engineer",
    "forward deployed engineer", "devops engineer", "site reliability engineer", "platform engineer", "growth engineer",
  ],
};

/** jobs.category slug -> field. "engineering" is the ingest default for many non-tech roles, so it is never trusted alone. */
const CATEGORY_FIELD: Record<string, string> = {
  software: "engineering", devops: "engineering", "qa-testing": "engineering", "cyber-security": "engineering",
  ai: "data", "ai-ml": "data", data: "data", "data-analytics": "data", "data-science": "data",
  design: "design", product: "product", marketing: "marketing", sales: "sales", finance: "finance",
  legal: "legal", hr: "hr", operations: "operations", "customer-support": "support", healthcare: "healthcare",
  // Categories with no job titles in the taxonomy (owner, 13 Dec): a saved category is the only signal a reader
  // can give for these, so each maps to itself. Without an entry the saved value reached the pool as nothing -
  // buildRelevancePrefilter({categories:["other"]}) returned null, the gate stood open and the feed was unfiltered.
  other: "other", education: "education", logistics: "logistics", "construction-trades": "construction-trades",
  hospitality: "hospitality", retail: "retail",
};
const UNTRUSTED_JOB_CATEGORIES = new Set(["engineering"]);
const GENERIC_ENGINEERING_TITLE = /\b(engineer|engineering|developer|programmer|technical)\b/i;

/** Words that say nothing about the field (seniority, generic job nouns). Never enough to pass the gate. */
const GATE_GENERIC_TOKENS = new Set([
  "and", "or", "the", "for", "with", "in", "at", "of", "to", "developer", "engineer", "specialist", "manager",
  "senior", "sr", "junior", "jr", "lead", "staff", "principal", "head", "director", "chief", "vp", "intern",
  "internship", "associate", "analyst", "consultant", "coordinator", "officer", "executive", "representative",
  "assistant", "administrator", "remote", "contract", "full", "time", "part", "level", "entry", "mid",
]);

const MAX_PROFILE_SKILLS = 40;
const MAX_PREFILTER_SKILLS = 15;
// SQL prefilter cap (owner P0, 6 Dec): only the top 3 saved roles feed the SQL OR. A term-level cap is
// NOT safe here: the OR is the recall superset for the relevance gate, and even a 1-role profile
// legitimately produces ~50 field/keyword terms - slicing them drops on-role jobs from the pool.
const MAX_PREFILTER_ROLES = 3;

const compileFieldKeywords = (m: Record<string, string[]>) =>
  Object.entries(m).map(([field, keywords]) => [field, termRegexes(keywords)] as const);
const EXCLUSIVE_FIELD_RES = compileFieldKeywords(EXCLUSIVE_FIELD_KEYWORDS);
const FIELD_TITLE_RES = compileFieldKeywords(FIELD_TITLE_KEYWORDS);

/** Fields a title (or a role the user typed) belongs to, from FIELD_TITLE_KEYWORDS. */
export function fieldsForTitle(text?: string | null): Set<string> {
  const t = (text || "").toLowerCase();
  const out = new Set<string>();
  if (!t) return out;
  for (const [field, res] of EXCLUSIVE_FIELD_RES) {
    if (res.some((re) => re.test(t))) return new Set([field]);
  }
  for (const [field, res] of FIELD_TITLE_RES) {
    if (res.some((re) => re.test(t))) out.add(field);
  }
  return out;
}

function fieldForCategory(category?: string | null): string | null {
  const c = (category || "").toLowerCase().trim();
  if (!c) return null;
  return CATEGORY_FIELD[c] ?? (FIELD_TITLE_KEYWORDS[c] ? c : null);
}

interface RelevanceProfile {
  roleTexts: string[];
  roleTokens: string[];
  fields: Set<string>;
  skills: string[];
}

/** What the gate compares a job against: target roles, resume titles/roles, user fields, resume skills. */
function relevanceProfile(answers?: OnboardingAnswers | null): RelevanceProfile | null {
  if (!answers) return null;
  const clean = (a?: (string | null | undefined)[] | null) =>
    (Array.isArray(a) ? a : []).filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim());
  const roleTexts = [
    ...clean(answers.roles),
    ...clean(answers.resumeProfile?.preferredRoles).map((s) => s.slice(0, 80)),
    ...clean(answers.resumeProfile?.jobTitles),
  ].slice(0, 20);
  const fields = new Set<string>();
  for (const r of roleTexts) fieldsForTitle(r).forEach((f) => fields.add(f));
  for (const c of clean(answers.categories)) {
    const f = fieldForCategory(c);
    if (f) fields.add(f);
  }
  // The value, as in prepareResume: "Tooling & DevOps: Kubernetes" is Kubernetes to the gate and to the SQL pool too.
  const skills = clean(answers.resumeProfile?.skills).map(skillValuePart).filter((s) => s.length >= 3).slice(0, MAX_PROFILE_SKILLS);
  const roleTokens = extractRoleTokens(roleTexts).filter((t) => t.length >= 3 && !GATE_GENERIC_TOKENS.has(t));
  if (roleTokens.length === 0 && fields.size === 0 && skills.length === 0) return null;
  return { roleTexts, roleTokens, fields, skills };
}

/**
 * Relevance gate.
 * - User with a known field (from target roles, resume titles or categories): the job must be in one of those
 *   fields. The job's field comes from the role noun in its title ("Commercial Counsel" -> legal,
 *   "Account Executive - Financial Services" -> sales), or from its category when the title names no field
 *   ("engineering", the ingest default for many non-tech roles, is not trusted alone).
 * - User with no classifiable field: the title must share a distinctive role word or a resume skill.
 * Users with no role/field/skill signals have nothing to compare against, so the gate is open for them.
 */
export function isRelevantToProfile(job: JobScoringCandidate, answers?: OnboardingAnswers | null): boolean {
  return isRelevantPrepared(job, prepareRelevance(answers));
}

type PreparedRelevance = { fields: ReadonlySet<string>; termRes: RegExp[] } | null;

/** The gate's profile plus its role-word / skill matchers, built once per ranking call. */
function prepareRelevance(answers?: OnboardingAnswers | null): PreparedRelevance {
  const profile = relevanceProfile(answers);
  return profile && { fields: profile.fields, termRes: termRegexes([...profile.roleTokens, ...profile.skills]) };
}

function isRelevantPrepared(job: JobScoringCandidate, profile: PreparedRelevance): boolean {
  if (!profile) return true;
  const title = (job.title || "").toLowerCase();
  if (!title) return false;

  const sharesRoleWordOrSkill = () => profile.termRes.some((re) => re.test(title));

  if (profile.fields.size > 0) {
    // 1. The title's role noun decides when it names a field
    const titleFields = fieldsForTitle(title);
    if (titleFields.size > 0) return Array.from(titleFields).some((f) => profile.fields.has(f));

    // 2. Otherwise a trustworthy category decides
    const category = (job.category || "").toLowerCase().trim();
    const categoryField = UNTRUSTED_JOB_CATEGORIES.has(category) ? null : fieldForCategory(category);
    if (categoryField) return profile.fields.has(categoryField);

    // 3. "engineering" (the ingest default) only counts when the title itself says so ("Founding Engineer")
    if (UNTRUSTED_JOB_CATEGORIES.has(category) && profile.fields.has("engineering") && GENERIC_ENGINEERING_TITLE.test(title)) {
      return true;
    }
  }

  // 4. Nothing reliable in title or category: a distinctive shared role word or resume skill decides
  return sharesRoleWordOrSkill();
}

/**
 * A term as a literal inside the prefilter's alternation regex. `safe()` above already strips the characters that
 * would restructure the PostgREST clause (% _ ( ) , " ' ` ; \\ $ *); this escapes the ones the regex engine reads
 * as operators (. + ? [ ] { } ^ | and the backslash itself), so `c++`, `node.js` and `ci/cd` match themselves.
 */
function escapeRegexLiteral(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * SQL pre-filter for the candidate pool: a superset of the jobs the relevance gate can pass, so the
 * pool is "latest N relevant jobs" instead of "latest N jobs". Null when the gate is open (no signals).
 * Terms are plain words safe for PostgREST (no %_(),"'`;\\$* characters), emitted as one escaped
 * `title.imatch` alternation rather than one `title.ilike` arm per term.
 */
export function buildRelevancePrefilter(answers?: OnboardingAnswers | null): { orClause: string; terms: string[]; categories: string[] } | null {
  // Owner P0 (6 Dec): cap the SQL superset at the top 3 saved roles; the in-JS relevance gate still
  // scores against the full profile. (The route-level 8s query deadline is the actual stall guard.)
  const capped = answers ? { ...answers, roles: (answers.roles || []).slice(0, MAX_PREFILTER_ROLES) } : answers;
  const profile = relevanceProfile(capped);
  if (!profile) return null;
  const safe = (s: string) => s.toLowerCase().replace(/[%_(),"'`;\\$*]/g, " ").replace(/\s+/g, " ").trim();
  // Superset of every way isRelevantToProfile can pass a job. Every term goes through the shared title-term
  // rules (titleTerms.ts, owner 10 Dec): a resume heading or a degree is not a title, and the sibling builder
  // that already knew that is the one implementation both use. Before this the field keywords, every role
  // token and fifteen skills were OR'd unchecked, so "Summary" (0 rows on the live corpus) and "B.Tech"
  // (398 rows) cost 8,271ms against 294ms for the same OR without them.
  const terms = new Set<string>();
  const add = (t: string) => {
    const clean = safe(t);
    if (!clean || clean.length < 2) return;
    if (isNonRoleTerm(clean) || containsStrictDegree(clean)) return;
    terms.add(clean);
  };
  for (const f of Array.from(profile.fields)) {
    for (const k of [...(FIELD_TITLE_KEYWORDS[f] || []), ...(EXCLUSIVE_FIELD_KEYWORDS[f] || [])]) add(k);
  }
  if (profile.fields.has("engineering")) ["engineer", "engineering", "developer", "programmer", "technical"].forEach(add);
  // Role texts are filtered BEFORE tokenising, so a junk role ("B.Tech Computer Science") contributes no
  // words either ("tech", "computer", "science" would each have matched real titles).
  const cleanRoleTexts = profile.roleTexts.filter((t) => !isNonRoleTerm(t) && !containsStrictDegree(t));
  for (const t of extractRoleTokens(cleanRoleTexts)) { if (!GATE_GENERIC_TOKENS.has(t)) add(t); }
  for (const sk of profile.skills.slice(0, MAX_PREFILTER_SKILLS)) add(sk);
  // No term-level cap: the prefilter has to stay a superset of the in-JS gate, and slicing its terms drops
  // on-role jobs from the pool (owner P0, 6 Dec, pinned in relevancePrefilterCap.test.ts).
  const termList = Array.from(terms);
  const categories = Object.entries(CATEGORY_FIELD)
    .filter(([, f]) => profile.fields.has(f))
    .map(([c]) => c)
    .concat(Array.from(profile.fields).filter((f) => !UNTRUSTED_JOB_CATEGORIES.has(f)));
  const uniqueCategories = Array.from(new Set(categories));
  // One alternation, not one arm per term. Measured on production 13 Dec over 684,661 active rows with the
  // route's own select list and order (posted_at DESC NULLS LAST, id DESC, LIMIT 1000): the 53 leading-wildcard
  // arms a single "Backend Engineer" role produces cost 10,098 ms on the saved-country arm, because every
  // candidate row evaluates all 53 predicates and the country filter makes the walk 15x longer (32,708 rows
  // removed to collect 1,000 matches). The same predicate as one `imatch` alternation costs 211 ms, 48x, and
  // returns the identical 1,000 ids in the identical order: EXCEPT both ways returned 0 rows on three profiles,
  // one of them carrying regex metacharacters in its skills.
  //
  // `imatch` is PostgREST's `~*`, so this stays case-insensitive exactly as ILIKE was; a plain `match` would
  // silently halve the feed. Terms are regex-escaped: `c++` unescaped is an invalid pattern ("quantifier operand
  // invalid"), and escaped it matches the same 539 rows ILIKE '%c++%' matches, without admitting a "C Developer"
  // row. The value is double-quoted inside or(): unquoted, PostgREST parses the parentheses itself and answers
  // 400 "invalid regular expression: parentheses () not balanced".
  const parts: string[] = [];
  if (termList.length > 0) parts.push(`title.imatch."(${termList.map(escapeRegexLiteral).join("|")})"`);
  if (uniqueCategories.length > 0) parts.push(`category.in.(${uniqueCategories.join(",")})`);
  return { orClause: parts.join(","), terms: termList, categories: uniqueCategories };
}

/**
 * Shared-scorer inputs for a user with a confirmed resume (CandidateProfile): saved preferences plus the
 * resume's titles, headline and skills. With no saved target roles, the most recent resume title is the role.
 */
export function answersFromCandidate(
  candidate: CandidateProfile | null | undefined,
  preferences?: Partial<OnboardingAnswers> | null
): OnboardingAnswers {
  const jobTitles = (candidate?.experience || [])
    .map((e) => (typeof e?.role === "string" ? e.role.trim() : ""))
    .filter(Boolean)
    .slice(0, 5);
  const headline = typeof candidate?.headline === "string" ? candidate.headline.trim().slice(0, 80) : "";
  const savedRoles = (preferences?.roles || []).filter((r) => typeof r === "string" && r.trim());
  return {
    ...(preferences || {}),
    roles: savedRoles.length > 0 ? savedRoles : jobTitles.slice(0, 1),
    resumeProfile: {
      jobTitles,
      skills: Array.isArray(candidate?.skills) ? candidate!.skills.filter((s) => typeof s === "string") : [],
      preferredRoles: headline ? [headline] : [],
    },
  };
}

export interface ScoredJobResult<T = any> {
  job: T;
  score: number;
  breakdown: JobScoreBreakdown;
  reasons: string[];
  /**
   * True when an eligibility rule excluded the row (seniority, country, salary, or a title far above the reader's level).
   * Distinct from "scored 0": since the number became the resume against the job, a row can score 0 for reasons that have
   * nothing to do with eligibility, and the ranker must not drop a row for a score it was never able to earn.
   */
  ineligible?: boolean;
}

const GENERIC_ROLE_STOPWORDS = new Set([
  "and",
  "or",
  "the",
  "for",
  "with",
  "in",
  "at",
  "of",
  "to",
  "developer",
  "engineer",
  "specialist",
  "manager",
]);

/**
 * Checks if the user provided substantive onboarding answers.
 */
export function hasOnboardingAnswers(answers?: OnboardingAnswers | null): boolean {
  if (!answers) return false;

  const hasRoles = Array.isArray(answers.roles) && answers.roles.some((r) => r && r.trim().length > 0);
  const hasExp = Boolean(answers.experienceLevel && answers.experienceLevel.trim().length > 0);
  const hasRemote = Boolean(answers.remotePreference && answers.remotePreference.trim().length > 0);
  const hasLocs = Array.isArray(answers.locations) && answers.locations.some((l) => l && l.trim().length > 0);
  const hasTypes = Array.isArray(answers.employmentTypes) && answers.employmentTypes.some((t) => t && t.trim().length > 0);
  const hasCats = Array.isArray(answers.categories) && answers.categories.some((c) => c && c.trim().length > 0);
  const hasMinSalary = typeof answers.minSalary === "number" && answers.minSalary > 0;
  const hasCountry = Boolean(
    (answers.country && answers.country.trim().length > 0) ||
    (answers.countryCode && answers.countryCode.trim().length > 0)
  );

  return hasRoles || hasExp || hasRemote || hasLocs || hasTypes || hasCats || hasMinSalary || hasCountry;
}

/**
 * Extracts normalized tokens from role strings.
 */
function extractRoleTokens(roles: string[]): string[] {
  const tokens = new Set<string>();
  for (const r of roles) {
    if (!r || typeof r !== "string") continue;
    const clean = r.toLowerCase().replace(/[^a-z0-9+#\s-]/g, " ").trim();
    if (!clean) continue;
    tokens.add(clean); // Full role phrase
    const words = clean.split(/[\s-]+/).filter((w) => w.length >= 2);
    for (const w of words) {
      if (!GENERIC_ROLE_STOPWORDS.has(w)) {
        tokens.add(w);
      }
    }
  }
  return Array.from(tokens);
}

export type JobScoringCandidate = {
  title?: string | null;
  category?: string | null;
  location?: string | null;
  country?: string | null;
  country_code?: string | null;
  remote?: boolean | null;
  remote_scope?: string | null;
  remote_eligibility?: string | null;
  job_type?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  first_seen_at?: string | null;
  company?: string | null;
  company_id?: string | null;
  companyId?: string | null;
  companyGroupId?: string | null;
  [key: string]: any;
};

/**
 * Scores a single job against onboarding answers.
 * Returns score (0 - 100) and breakdown.
 */
/** 0 = exclude (executive), 0.5 = strong down-weight (Staff/Principal), 1 = no change. Title is lowercased. */
export function seniorityFactorForMid(title: string): number {
  if (/\b(vp|svp|evp|vice president|director|head|chief)\b/.test(title)) return 0;
  // shortcut: "staff accountant/auditor" are entry/mid finance titles; extend this list if other fields misfire.
  if (/\bprincipal\b|\bstaff\b(?!\s+(accountant|auditor))/.test(title)) return 0.5;
  return 1;
}

/**
 * Card and detail show one stored score: the one the feed attached to this job, but only when the feed row and
 * this job carry the same server score-input revision. A different or missing revision means the inputs may have
 * changed, so the feed score is not adopted.
 */
export function withFeedScore<T extends { id: string; matchScore?: number | null; scoreRevision?: string | null }>(
  job: T,
  feed: readonly { id: string; matchScore?: number | null; scoreRevision?: string | null }[]
): T {
  const row = feed.find((j) => j.id === job.id);
  if (!row || typeof row.matchScore !== "number" || !row.scoreRevision || row.scoreRevision !== job.scoreRevision) return job;
  return row.matchScore !== job.matchScore ? { ...job, matchScore: row.matchScore } : job;
}

function isRemoteJob(job: JobScoringCandidate): boolean {
  return (
    job.remote === true ||
    (job.remote_scope || "").toLowerCase() === "remote" ||
    (job.remote_scope || "").toLowerCase() === "worldwide" ||
    (job.remoteScope || "").toLowerCase() === "remote" ||
    (job.remoteScope || "").toLowerCase() === "worldwide" ||
    (job.location || "").toLowerCase().includes("remote")
  );
}

/** Everything the scorer derives from the answers alone, built once per ranking call instead of once per job. */
interface PreparedAnswers {
  answers: OnboardingAnswers;
  userRemote: string;
  userExp: string;
  /** Two or more saved levels (e.g. "entry,senior"): a job scores as its best-fitting selected level. */
  userExpLevels: CanonicalExperienceLevel[];
  /** [as typed (for reasons), lowercased+trimmed] */
  userLocations: [string, string][];
  countries: NormalizedUserCountries;
  userRoles: [string, string][];
  roleTokens: string[];
  userCategories: string[];
  userJobTypes: string[];
  relevance: PreparedRelevance;
  resume: PreparedResume | null;
  preferredKeys: ReadonlySet<string>;
}

/** Resolves the saved experience level through the shared parser (see below). */
function resolveUserExperience(raw?: string | null): { userExp: string; userExpLevels: CanonicalExperienceLevel[] } {
  // Every saved value goes through the shared parser, so an alias ("junior", "entry level") scores exactly
  // like its canonical level. A value the parser does not know keeps the legacy lowercase string.
  const levels = parseExperienceLevels(raw);
  if (levels.length === 0) return { userExp: (raw || "").toLowerCase().trim(), userExpLevels: [] };
  if (levels.length === CANONICAL_EXPERIENCE_LEVELS.length) return { userExp: "", userExpLevels: [] };
  if (levels.length === 1) return { userExp: levels[0], userExpLevels: [] };
  return { userExp: "", userExpLevels: levels };
}

function prepareAnswers(answers: OnboardingAnswers): PreparedAnswers {
  const userLocations = [
    ...(answers.locations || []),
    ...(answers.country ? [answers.country] : []),
    ...(answers.countryCode ? [answers.countryCode] : []),
  ].filter((l): l is string => Boolean(l && l.trim().length > 0));
  const userRoles = (answers.roles || []).filter((r) => r && r.trim().length > 0);
  return {
    answers,
    userRemote: (answers.remotePreference || "").toLowerCase().trim(),
    ...resolveUserExperience(answers.experienceLevel),
    userLocations: userLocations.map((l) => [l, l.toLowerCase().trim()]),
    countries: normalizeUserCountries(userLocations),
    userRoles: userRoles.map((r) => [r, r.toLowerCase().trim()]),
    roleTokens: extractRoleTokens(userRoles).filter((t) => t.length >= 3),
    userCategories: (answers.categories || []).filter((c) => c && c.trim().length > 0).map((c) => c.toLowerCase()),
    userJobTypes: (answers.employmentTypes || []).map((t) => t.toLowerCase().trim()).filter(Boolean),
    relevance: prepareRelevance(answers),
    resume: prepareResume(answers.resumeProfile),
    preferredKeys: new Set(
      (Array.isArray(answers.preferredSkills) ? answers.preferredSkills : [])
        .filter((s): s is string => typeof s === "string")
        .map(skillKey)
        .filter(Boolean)
    ),
  };
}

/**
 * Recency points (continuous 0-5 decay, halving every 7 days) the scorer gives a job at `now`, using the scorer's own date fallback.
 * Shared with scoreInputRevision so a score's time-dependent state is part of its revision.
 */
export function recencyPoints(
  job: { posted_at?: string | null; created_at?: string | null; first_seen_at?: string | null },
  now: number
): number {
  const dateStr = job.posted_at || job.created_at || job.first_seen_at;
  if (!dateStr) return 0;
  const postTime = new Date(dateStr).getTime();
  if (isNaN(postTime)) return 0;
  const ageHours = Math.max(0, (now - postTime) / (1000 * 60 * 60));
  // Continuous decay from the exact age (owner, 6 Dec), not 0/1/3/5 buckets: identical sums made whole
  // rows of near-identical cards show the same score. 5 pts fresh, halving every 7 days (~2.5 at a week,
  // ~1.1 at two weeks, ~0.3 at a month). Kept fractional here; rounded only at the display clamp.
  return 5 * Math.pow(0.5, ageHours / (24 * 7));
}

/** `now`: the response's reference instant; pass the same one to scoreInputRevision for the same row. */
export function scoreJobRecommendation(
  job: JobScoringCandidate,
  answers: OnboardingAnswers,
  now: number = Date.now(),
  opts?: ScoreOptions
): ScoredJobResult {
  const prepared = prepareAnswers(answers);
  const result = scorePrepared(job, prepared, now, opts);
  // The shadow pair, on a bounded sample: only a row the request's shadow took is scored a second time, by the version
  // this one replaces, on the same prepared answers (no second query, no second response path). The pair goes into the
  // request's summary line, and an individual line is written only where the two differ. Callers that ask for a
  // specific version (the shadow itself) never recurse.
  if (opts?.scorerVersion === undefined && opts?.shadow && opts.shadow.takes(opts.shadowIndex ?? -1)) {
    const previous = scorePrepared(job, prepared, now, { ...opts, scorerVersion: PREVIOUS_MATCH_SCORE_VERSION as 15 | 16 | 17 | 18 | 19 });
    opts.shadow.record(result.score, previous.score);
    if (result.score !== previous.score) logScoreVersionPair(job, result.score, previous.score);
  }
  return result;
}

/** One line per scored row: the number that is shown and the number the previous scorer would show for it. */
export function logScoreVersionPair(job: JobScoringCandidate, current: number, previous: number): string {
  // `JobScoringCandidate` carries its id through its index signature, so a narrower `{ id?: string | null }` here
  // rejected every real caller (TS2559: no properties in common with a weak type). The candidate is the shape
  // that actually arrives.
  const line = `[ScoreVersion] v${MATCH_SCORE_VERSION}=${current} v${PREVIOUS_MATCH_SCORE_VERSION}=${previous} job=${job.id ?? "?"}`;
  console.log(line);
  return line;
}

function scorePrepared(job: JobScoringCandidate, p: PreparedAnswers, now: number, opts?: ScoreOptions): ScoredJobResult {
  if (p.userExpLevels.length < 2) return scorePreparedForLevel(job, p, now, opts);
  // Several selected levels: any match counts. The job gets the result of its best-fitting level
  // (first level wins a tie, in canonical order), so card, detail and unlock scores stay equal.
  let best: ScoredJobResult | null = null;
  for (const level of p.userExpLevels) {
    const r = scorePreparedForLevel(job, { ...p, userExp: level, userExpLevels: [] }, now, opts);
    if (!best || r.score > best.score) best = r;
  }
  return best as ScoredJobResult;
}

function scorePreparedForLevel(job: JobScoringCandidate, p: PreparedAnswers, now: number, opts?: ScoreOptions): ScoredJobResult {
  const { answers, userExp, userLocations } = p;
  const reasons: string[] = [];
  const title = (job.title || "").toLowerCase();

  // --- HARD FILTERS & STRONG RANKING SIGNALS ---

  // 1. Work model: a saved "remote" preference (onboarding "Open to Remote") is additive. Remote roles
  // are boosted below, but eligible preferred-location jobs stay. Only the explicit workModel feed filter
  // restricts to remote.

  // 2. Seniority Level Hard Filter:
  // An entry-level seeker must NEVER match Senior, Staff, Lead, Principal, Director, Manager roles
  const isLeadOrPrincipal = /\b(lead|staff|principal|head|director|architect|manager|vp|chief)\b/i.test(title);
  const isSenior = /\b(senior|sr\.?)\b/i.test(title);
  const isJuniorOrEntry = isEarlyCareerJob(job.title, job.job_type);

  // Owner, 14 Dec: the entry-level seniority rule was still the old hard zero while the mid path had moved to a
  // damping, and on a measured account it zeroed 1,563 of 3,143 Mumbai jobs - half the pool, the largest single
  // exclusion. A stretch title is a low score, not a vanished row, so an entry or intern reader now keeps the row with
  // the same shape the mid path uses: the score is damped above the base instead of dropped to 0.
  let entrySeniorityFactor = 1;
  if ((userExp === "entry" || userExp === "intern") && (isSenior || isLeadOrPrincipal)) {
    const above = /\b(lead|staff|principal|head|architect)\b/i.test(title);
    const executive = /\b(director|vp|chief|manager)\b/i.test(title);
    entrySeniorityFactor = executive ? 0.25 : above ? 0.35 : 0.5;
    reasons.push("Seniority mismatch: Senior/Staff/Lead role for entry-level seeker");
  }

  if ((userExp === "senior" || userExp === "lead") && isJuniorOrEntry) {
    return {
      ineligible: true,
      job,
      score: 0,
      breakdown: {
        skillsScore: 0, experienceScore: 0, seniorityScore: 0, industryScore: 0, recencyScore: 0,
        stated: { skills: false, experience: false, seniority: false, industry: false },
      },
      reasons: ["Seniority mismatch: Entry/Junior/Intern role for senior/lead seeker"],
    };
  }

  if (userExp === "director" && isJuniorOrEntry && !isDirectorTitle(job.title)) {
    return {
      ineligible: true,
      job,
      score: 0,
      breakdown: {
        skillsScore: 0, experienceScore: 0, seniorityScore: 0, industryScore: 0, recencyScore: 0,
        stated: { skills: false, experience: false, seniority: false, industry: false },
      },
      reasons: ["Seniority mismatch: Entry/Junior/Intern role for director/executive seeker"],
    };
  }

  // 3. Country / Geographic Hard Filter:
  // Jobs restricted outside user country preferences are disqualified (unless worldwide remote)
  if (userLocations.length > 0) {
    const eligible = isJobEligible(job, p.countries);
    if (!eligible) {
      return {
      ineligible: true,
        job,
        score: 0,
        breakdown: {
          skillsScore: 0, experienceScore: 0, seniorityScore: 0, industryScore: 0, recencyScore: 0,
          stated: { skills: false, experience: false, seniority: false, industry: false },
        },
        reasons: ["Location mismatch: job restricted outside user preferences"],
      };
    }
  }

  // 4. Salary Hard Filter:
  // If the job explicitly offers maximum compensation below user minSalary requirement, disqualify
  if (typeof answers.minSalary === "number" && answers.minSalary > 0) {
    const rawMax =
      job.salary_max ??
      job.max_amount ??
      job.salaryMax ??
      job.salary_min ??
      job.min_amount ??
      job.salaryMin;
    if (typeof rawMax === "number" && rawMax > 0) {
      const rawPeriod = (job.salary_period || job.period || (job as any).salaryPeriod || "")
        .toString()
        .trim();
      const normalizedPeriod = rawPeriod ? detectPayPeriod(rawPeriod) : null;
      const isExplicitPeriod = Boolean(rawPeriod);

      let annualMax = rawMax;
      if (normalizedPeriod === "hourly") {
        annualMax = rawMax * 2080;
      } else if (normalizedPeriod === "monthly") {
        annualMax = rawMax * 12;
      } else if (normalizedPeriod === "yearly") {
        annualMax = rawMax;
      } else {
        // Never guess monthly when the period is explicit
        if (!isExplicitPeriod) {
          if (rawMax < 500) {
            annualMax = rawMax * 2080;
          } else if (rawMax < 25000) {
            annualMax = rawMax * 12;
          }
        }
      }

      // Currency comparison:
      // Compare user's salaryCurrency with job currency.
      // Skip the salary filter for a job whose currency can't be compared (don't silently compare across currencies).
      const userCurrency = (answers.salaryCurrency || "USD").toString().toUpperCase().trim();
      let jobCurrency = (
        job.currency ||
        job.salary_currency ||
        (job as any).salaryCurrency ||
        ""
      ).toString().toUpperCase().trim();

      if (!jobCurrency && typeof job.salary_text === "string" && job.salary_text.trim()) {
        const parsed = parseSalary(job.salary_text, {
          location: job.location || undefined,
          countryCode: job.country_code || undefined,
          isExplicitSalaryField: true,
        });
        if (parsed.currency) {
          jobCurrency = parsed.currency.toUpperCase().trim();
        }
      }

      // If job currency is unknown:
      // If user specified a non-USD currency, we cannot compare -> skip filter.
      // If user is USD, default unknown job currency to USD (platform standard).
      if (!jobCurrency) {
        if (answers.salaryCurrency && answers.salaryCurrency.toUpperCase().trim() !== "USD") {
          jobCurrency = "";
        } else {
          jobCurrency = "USD";
        }
      }

      if (jobCurrency) {
        let comparableAnnualMax: number | null = null;
        if (jobCurrency === userCurrency) {
          comparableAnnualMax = annualMax;
        } else {
          comparableAnnualMax = convertCurrency(annualMax, jobCurrency, userCurrency);
        }

        // If currency can be compared and compensation is strictly below minimum requirement, disqualify
        // No 80% tolerance: minimum means minimum
        if (comparableAnnualMax !== null && comparableAnnualMax < answers.minSalary) {
          return {
      ineligible: true,
            job,
            score: 0,
            breakdown: {
              skillsScore: 0, experienceScore: 0, seniorityScore: 0, industryScore: 0, recencyScore: 0,
              stated: { skills: false, experience: false, seniority: false, industry: false },
            },
            reasons: ["Salary mismatch: compensation below minimum salary requirement"],
          };
        }
      }
    }
  }

  // 5. Relevance gate.
  //
  // Owner, 14 Dec: a row with no overlap with the target role, field or skills is a weak match, not a zero one. It
  // used to return here with score 0 and an all-zero breakdown, which printed 0% on the card and told the reader
  // nothing about why - the parts were never measured. The row is now scored like any other: its role part comes out
  // at 0 on its own, and the total lands near SCORE_BASE because role dominates it. The breakdown is real, so the
  // bars beside the number explain it.
  const relevant = isRelevantPrepared(job, p.relevance);
  if (!relevant) reasons.push("No overlap with your target role, field or skills");

  // --- DETERMINISTIC SCORING (For Qualifying Roles) ---

  // --- THE NUMBER: four questions about the resume against this job (owner, 14 Dec, second shape) ---
  //
  // The saved preferences no longer contribute: he rejected Role / Job type / Location on the live page. They stay as the feed's
  // filters, and the eligibility rules above (seniority, country, salary, relevance) still decide which rows are offered at all.
  const scorerVersion: 15 | 16 | 17 | 18 | 19 = opts?.scorerVersion ?? (MATCH_SCORE_VERSION as 15 | 16 | 17 | 18 | 19);
  const skillsPart = resumeSkillsPart(job, p.resume, scorerVersion);
  const experiencePart = resumeExperiencePart(job, p.resume);
  const seniorityPart = resumeSeniorityPart(job, p.resume, scorerVersion);
  const industryPart = resumeIndustryPart(job, p.resume);
  const rolePart = resumeRolePart(job, p);
  for (const part of [skillsPart, experiencePart, seniorityPart, industryPart]) {
    if (part.reason) reasons.push(part.reason);
  }

  const parts = [
    { key: "skills" as const, weight: SCORE_PART_WEIGHTS.skills, max: SCORE_PART_MAX.skills, part: skillsPart },
    { key: "experience" as const, weight: SCORE_PART_WEIGHTS.experience, max: SCORE_PART_MAX.experience, part: experiencePart },
    { key: "seniority" as const, weight: SCORE_PART_WEIGHTS.seniority, max: SCORE_PART_MAX.seniority, part: seniorityPart },
    { key: "industry" as const, weight: SCORE_PART_WEIGHTS.industry, max: SCORE_PART_MAX.industry, part: industryPart },
  ];
  // A part the job does not state is not a zero: the mix is taken over the parts that exist, so a posting that never mentions a
  // level is judged on skills, seniority and industry instead of being marked down for the missing sentence.
  const statedWeight = parts.reduce((n, x) => n + (x.part.stated ? x.weight : 0), 0);
  const stated = {
    skills: skillsPart.stated,
    experience: experiencePart.stated,
    seniority: seniorityPart.stated,
    industry: industryPart.stated,
  };
  const unstated: Partial<Record<"skills" | "experience" | "seniority" | "industry", UnstatedSide>> = {};
  if (!skillsPart.stated && skillsPart.missing) unstated.skills = opts?.paidInputsStripped ? "plan" : skillsPart.missing;
  if (!experiencePart.stated && experiencePart.missing) unstated.experience = experiencePart.missing;
  if (!seniorityPart.stated && seniorityPart.missing) unstated.seniority = seniorityPart.missing;
  if (!industryPart.stated && industryPart.missing) unstated.industry = industryPart.missing;
  // A part nobody could measure is unknown, and unknown is neither one nor zero: it is credited at
  // STRIPPED_PART_CREDIT and stays in the denominator.
  //
  // This replaces the renormalisation that used to be here (owner, 15 Dec, second pass). Renormalising meant a posting
  // that listed no skills - 62% of the newest rows - was scored over the three parts it did state, so a row with a
  // matching title, the years it asks for and the same category reached 99 without anything ever comparing the resume
  // to the posting. Measured on the 360-row route sweep: 81 of 360 rows printed 99 before this, 36 after, and the 36
  // are rows where all four parts were stated and satisfied. A job that stays silent about a part is still not marked
  // down for it; it just cannot be called perfect on it.
  const statedPoints = parts.reduce((n, x) => n + (x.part.stated ? x.weight * Math.min(1, x.part.points / x.max) : 0), 0);
  // 7.2 case 3 (23 Dec): the skills part earns NOTHING when the JOB is the side that said nothing. It is the one part
  // that compares the resume against the posting's own text, so a posting that names no skill has not passed that
  // question - and crediting it at half of the measured mix let silence out-earn a real match: the same job with no
  // skills scored 55.44 while the same job listing ten skills, six of which the reader has, scored 34.77. Silence on
  // the other three parts keeps the half credit, because there a missing sentence means no requirement to meet, and a
  // reader whose own resume did not parse (or whose plan hid the input) keeps it too - the reader is not marked down
  // for what they did not say.
  // The credit a part earns when nobody measured it. Seniority is lower on purpose (owner, 24 Dec): an unstated level
  // must sit below every stated stretch that is meant to beat it. seniorityFraction is 1.0 / 0.6 / 0.5 / 0.4 / 0.3 for a
  // gap of 0-4, and the 22 Dec note chose those steps so each stays above the silence credit - but at 0.5 that held for
  // one step and failed for two: silence and a two-level stretch tied, and the tie broke 1.65 points the wrong way on a
  // thin posting (Senior 58.91 above an unstated Frontend 57.26 for an entry reader). At 0.45, one step 0.6, two 0.5 and
  // three 0.4 all sit above silence, and a four-level stretch at 0.3 still earns less than a level nobody stated.
  const SILENCE_CREDIT: Record<"skills" | "experience" | "seniority" | "industry", number> = {
    skills: STRIPPED_PART_CREDIT,
    experience: STRIPPED_PART_CREDIT,
    seniority: 0.45,
    industry: STRIPPED_PART_CREDIT,
  };
  // Both of this file's 24 Dec rules are 16-only, for the same reason as the thin-list cutoff: 15 must reproduce 15.
  const silenceCredit = (key: "skills" | "experience" | "seniority" | "industry") =>
    scorerVersion === 15 ? STRIPPED_PART_CREDIT : SILENCE_CREDIT[key];
  const unmeasuredCredit = parts.reduce((n, x) => {
    if (x.part.stated) return n;
    const silentSide = unstated[x.key];
    return n + x.weight * (x.key === "skills" && silentSide === "job" ? 0 : silenceCredit(x.key));
  }, 0);
  // What we cannot see is credited at half of what we can see, not at half of the maximum. A row whose measurable parts
  // all pass gets 0.5 for the part nobody could measure; a row whose measurable parts all fail gets nothing for it, so a
  // posting that shares nothing with the resume still scores 0 and prints the floor instead of being lifted by silence.
  let measuredMix = statedWeight === 0 ? 0 : statedPoints / statedWeight;
  // 18: a skill that matches must not cost points. A partly matched list lowers this mix, and the mix sets the credit of
  // the silent parts, so a job could score below the same job with no list. The mix is held at the point where they tie.
  const skillPoints = skillsPart.stated ? SCORE_PART_WEIGHTS.skills * Math.min(1, skillsPart.points / SCORE_PART_MAX.skills) : 0;
  const skillsMatched = scorerVersion >= 18 && skillPoints > 0;
  const otherWeight = parts.reduce((n, x) => n + (x.key !== "skills" && x.part.stated ? x.weight : 0), 0);
  if (skillsMatched && otherWeight > 0 && unmeasuredCredit > 0) {
    measuredMix = Math.max(measuredMix, (statedPoints - skillPoints) / otherWeight - skillPoints / unmeasuredCredit);
  }
  const totalWeight = parts.reduce((n, x) => n + x.weight, 0);
  // 24 Dec: a row that states NOTHING in any scored dimension scored 0 even when its title was the reader's own
  // target role. Measured on production: 171,272 active rows (21.55%) are missing all four, and 310 of the newest 1,000
  // (31.0%). Title match could not help them because it enters the number only as a veto. This is the narrow fix: leave
  // the four parts, the weights and every stated row exactly as they are, and give the nothing-measurable class its
  // score from the one thing it does say - whether the title names the role the reader asked for.
  //
  // ROLE_ONLY_CREDIT is deliberately below every stated stretch, so this lifts the class off zero without putting it
  // above a row that states real evidence. A row that matches nothing still scores 0: role points 0 -> mix 0.
  // A reader with no resume has nothing to be compared against, and the number is the resume against the job: with no
  // resume the role part is read from the reader's saved answers, so without this guard a reader who has uploaded
  // nothing would score 24.75 on every posting whose title matches the role they picked, which is exactly the
  // "a reader with no resume scores nothing" contract (recommendationsScoring.test.ts). The credit is for a resume that
  // matched the role on a posting that states nothing, not for a preference.
  // 17-only, like the 16-only rules above: 16 has to reproduce 16, or the shadow pair measures this change twice and
  // the previous scorer stops being a control.
  // 18: a job that states only its skills, some of them the reader's, keeps the credit its title would earn alone.
  const roleOnly =
    scorerVersion >= 17 && (statedWeight === 0 || (skillsMatched && otherWeight === 0)) && p.resume !== null && rolePart.stated && rolePart.points > 0
      ? ROLE_ONLY_CREDIT * (rolePart.points / SCORE_PART_MAX.role)
      : 0;
  const partsMix = (statedPoints + unmeasuredCredit * measuredMix) / totalWeight;
  const mix = Math.max(partsMix, roleOnly);

  // Recency is NOT part of the number any more (owner, 14 Dec): it orders rows that score the same. It is still returned in
  // the breakdown because the page-order tie-break reads it.
  const recencyScore = recencyPoints(job, now);

  // Owner, 14 Dec (second shape): the number is the four parts and nothing else. The saved-level damping that used to
  // multiply it does not any more - a hidden factor is a number the four tiles cannot explain, and the saved level is a
  // preference, which he took out of the number. What survives is the eligibility half: a title far above the reader's
  // saved level is not offered at all.
  const seniorityFactor = Math.min(entrySeniorityFactor, userExp === "mid" ? seniorityFactorForMid(title) : 1);
  if (seniorityFactor < 1) reasons.push("Seniority well above preferred level");
  if (seniorityFactor === 0) {
    return {
      job,
      score: 0,
      breakdown: {
        skillsScore: 0, experienceScore: 0, seniorityScore: 0, industryScore: 0, recencyScore,
        stated: { skills: false, experience: false, seniority: false, industry: false },
      },
      reasons: [...reasons, "Title far above your level"],
      ineligible: true,
    };
  }

  // The number is the resume match itself, 0-99: 99 x the weighted mix of the four stated parts. There is no base any more -
  // a base was what let a row score with no resume at all, and the resume is now the only input. A row whose parts are all
  // unstated scores 0 with the reason saying so, rather than being handed a flattering floor.
  const totalScore = 99 * mix;

  const breakdown: JobScoreBreakdown = {
    skillsScore: skillsPart.points,
    experienceScore: experiencePart.points,
    seniorityScore: seniorityPart.points,
    industryScore: industryPart.points,
    recencyScore,
    stated,
  };
  // Recorded beside the breakdown, not on it (see UNSTATED_SIDES). Only when a part is actually unstated.
  if (Object.keys(unstated).length > 0) UNSTATED_SIDES.set(breakdown, unstated);
  // The same recording for the parts' shares of the number (owner, 21 Dec, option (a)). Each share is the part's weight
  // times how much of it the posting satisfied, on the 0-99 scale, so the four of them add up to `totalScore` exactly;
  // an unstated part carries the credit the mix already gives it (half the reader's measured mix), which is what lets a
  // bar show credit as credit instead of as a measurement. Beside the breakdown for the same reason as the sides: the
  // key set is pinned.
  // 7.2 case 3: the share follows the same credit the number gives the part, including the zero the skills part takes
  // when the JOB named nothing. Without this the bars and the number disagreed on exactly those rows - a bar showing 52
  // under a number saying 39 - which is the parity this whole mechanism exists to keep.
  const unstatedCreditFor = (key: "skills" | "experience" | "seniority" | "industry") =>
    key === "skills" && unstated.skills === "job" ? 0 : silenceCredit(key) * measuredMix;
  const shareOf = (key: "skills" | "experience" | "seniority" | "industry", part: { points: number; stated: boolean }, weight: number, max: number) =>
    99 * weight * (part.stated ? Math.min(1, part.points / max) : unstatedCreditFor(key));
  PART_SHARES.set(breakdown, {
    skills: shareOf("skills", skillsPart, SCORE_PART_WEIGHTS.skills, SCORE_PART_MAX.skills),
    experience: shareOf("experience", experiencePart, SCORE_PART_WEIGHTS.experience, SCORE_PART_MAX.experience),
    seniority: shareOf("seniority", seniorityPart, SCORE_PART_WEIGHTS.seniority, SCORE_PART_MAX.seniority),
    industry: shareOf("industry", industryPart, SCORE_PART_WEIGHTS.industry, SCORE_PART_MAX.industry),
    // The points the title earned are a part of their own, or the bars add up to 0 under a number that says 25.
    ...(roleOnly > partsMix ? { role: 99 * (roleOnly - partsMix) } : {}),
  });

  return { job, score: totalScore, breakdown, reasons };
}

/**
 * Ranks an array of jobs according to onboarding answers.
 * If answers are empty or null, falls back cleanly to latest jobs (posted_at DESC).
 */
export function rankJobsByRecommendation<T extends JobScoringCandidate = JobScoringCandidate>(
  jobs: T[],
  answers?: OnboardingAnswers | null,
  now: number = Date.now(),
  /**
   * Saved-role exceptions: titles the user saved that the Level filter would exclude ("Senior Software Engineer"
   * saved with Level = Entry). The SQL pool admits them as an exception inside the level clause; the ranker has to
   * agree or the exception dies here. A row whose title matches one of these is scored against the saved role -
   * the level requirement is dropped from its score, so it earns a real score from the role/field/skills match
   * instead of being zeroed by a seniority rule the user's own saved title contradicts.
   *
   * It is scored, not exempted: an exempted row would carry a matchScore that means nothing and the card would
   * describe a match that was never computed.
   */
  options?: { roleExceptions?: string[]; relaxRelevance?: boolean }
): (T & { _matchScore?: number; matchScore?: number })[] {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return [];
  }

  // Fallback when a user has no answers: return all jobs, optionally boosted by resume
  if (!hasOnboardingAnswers(answers)) {
    const hasResume = hasResumeSignals(answers?.resumeProfile);
    if (!hasResume) {
      return [...jobs].sort((a, b) => {
        const timeA = new Date(a.posted_at || a.created_at || a.first_seen_at || 0).getTime();
        const timeB = new Date(b.posted_at || b.created_at || b.first_seen_at || 0).getTime();
        if (timeB !== timeA) {
          return timeB - timeA;
        }
        const idA = String(a.id ?? "");
        const idB = String(b.id ?? "");
        return idB.localeCompare(idA);
      });
    }

    // With a resume but no other onboarding answers: every row is scored and served, and the resume decides the order.
    // Owner, 14 Dec: this path used to keep only rows the relevance gate passed - a filter the reader never set - so a
    // reader who uploaded a resume and skipped the questions got a feed thinned by it. Under the four-part rule no
    // overlap is a weak match, not a zero one: the parts say what matched, and a row with nothing in common lands at 0
    // and sorts last.
    const prepared = prepareAnswers(answers!);
    const scored = jobs.map((job) => ({ job, score: scorePrepared(job, prepared, now).score }));

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const timeA = new Date(a.job.posted_at || a.job.created_at || a.job.first_seen_at || 0).getTime();
      const timeB = new Date(b.job.posted_at || b.job.created_at || b.job.first_seen_at || 0).getTime();
      if (timeB !== timeA) return timeB - timeA;
      const idA = String(a.job.id ?? "");
      const idB = String(b.job.id ?? "");
      return idB.localeCompare(idA);
    });

    return scored.map((s) => ({
      ...s.job,
      _matchScore: s.score,
      matchScore: s.score,
    }));
  }

  // Determine eligibility solely from base onboarding answers (resume is a soft score boost only)
  const base = prepareAnswers({ ...answers!, resumeProfile: undefined, preferredSkills: undefined });
  // The same answers with the level requirement removed, for rows a saved role admits past the Level filter.
  const exceptionTerms = (options?.roleExceptions ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2);
  const baseForException = exceptionTerms.length > 0
    ? prepareAnswers({ ...answers!, resumeProfile: undefined, preferredSkills: undefined, experienceLevel: undefined })
    : null;
  const fullForException = baseForException && hasResumeSignals(answers!.resumeProfile)
    ? prepareAnswers({ ...answers!, experienceLevel: undefined })
    : null;
  // Without resume signals the full answers score exactly like the base answers, so the base result is reused.
  const full = hasResumeSignals(answers!.resumeProfile) || (answers!.preferredSkills?.length ?? 0) > 0 ? prepareAnswers(answers!) : null;

  const qualifyingScored: ScoredJobResult[] = [];
  for (const job of jobs) {
    // A row a saved role admits past the Level filter is scored against that role, not against the level.
    const title = String((job as { title?: string }).title ?? "").toLowerCase();
    const isRoleException = baseForException !== null && exceptionTerms.some((t) => title.includes(t));
    const baseHere = isRoleException ? baseForException! : base;
    const fullHere = isRoleException ? (fullForException ?? baseHere) : full;
    // Eligibility is the hard filters, stated as such (owner, 14 Dec): the base answers carry no resume, so the base
    // score is 0 for every row now - it can no longer be read as "ineligible". ineligible is set by the rules themselves
    // (seniority, country, salary, title far above the reader's level), and the number a row is ranked by comes from the
    // full answers, resume included.
    const baseScored = scorePrepared(job, baseHere, now);
    if (baseScored.ineligible) continue;
    const fullScored = fullHere ? scorePrepared(job, fullHere, now) : baseScored;
    if (fullScored.ineligible) continue;
    // Relevance decides what the ranked feed admits; the score only describes a row that is admitted. Those used to
    // be one thing - an off-role row scored 0 and the check above dropped it. The score no longer zeroes an off-role
    // row (it describes the match instead, see scoreJobRecommendation), so the admission rule is stated here, on the
    // same profile the score was built from, to keep the ranked feed's membership exactly as it was.
    // The role/field relevance gate. The continuation relaxes it (that is the whole point of the tier), and it does so
    // here rather than by blanking the reader's roles and resume: blanking the resume to loosen the gate also deleted
    // the score, so the same job read 0 in the tail and 88 in the feed.
    if (!options?.relaxRelevance) {
      if (!isRelevantPrepared(job, baseHere.relevance)) continue;
      if (fullHere && !isRelevantPrepared(job, fullHere.relevance)) continue;
    }
    // Work model: "remote" is additive (see scoreJobRecommendation); only "onsite" (not open to remote) excludes.
    if (base.userRemote === "onsite" && isRemoteJob(job)) continue;
    qualifyingScored.push(fullScored);
  }

  qualifyingScored.sort((a, b) => {
    // 1. Primary sort: recommendation score DESC
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    // 2. Secondary sort: recency DESC (posted_at desc)
    const timeA = new Date(a.job.posted_at || a.job.created_at || a.job.first_seen_at || 0).getTime();
    const timeB = new Date(b.job.posted_at || b.job.created_at || b.job.first_seen_at || 0).getTime();
    if (timeB !== timeA) {
      return timeB - timeA;
    }
    // 3. Deterministic tie-breaker: id DESC
    const idA = String(a.job.id ?? "");
    const idB = String(b.job.id ?? "");
    return idB.localeCompare(idA);
  });

  return qualifyingScored.map((s) => ({
    ...s.job,
    _matchScore: s.score,
    matchScore: s.score,
  }));
}

/**
 * Continuation rows (shown after the ranked matches): the same hard filters as the ranked list (seniority,
 * country eligibility, minimum salary, work model) with only the role/field relevance gate relaxed, so the
 * list keeps going instead of ending at the last role match. Never widens a job a hard filter excludes.
 *
 * The score gate is load-bearing and is not the reason the feed ended: under the relaxed answers a row that
 * only misses the role gate still scores positive, while a row excluded on seniority, country, location or
 * salary scores zero and must stay out. /api/jobs/recommended calls this for its continuation pool and its
 * tail path, and there the gate is the user's own filter.
 */
export function rankContinuation<T extends JobScoringCandidate = JobScoringCandidate>(
  jobs: T[],
  answers: OnboardingAnswers | null | undefined,
  now: number = Date.now(),
  /** Same saved-role exceptions rankJobsByRecommendation takes; forwarded so a relaxed tier does not zero a row a
   * saved role admitted past the Level filter. */
  options?: { roleExceptions?: string[] }
): (T & { _matchScore?: number; matchScore?: number })[] {
  if (!answers || jobs.length === 0) return jobs.length ? [...jobs] : [];
  // Owner, 14 Dec: the continuation relaxes the reader's PREFERENCES - that is what it is for - but the resume is the
  // number, not a preference. Blanking its titles and skills here left the ranker with no resume at all, so the same
  // job scored 0 in the tail and its four parts in the feed: a reader cannot tell those two rankers apart, and a 0
  // next to an 88 for one job reads as a bug because it is one. The relevance gate this used to loosen no longer
  // excludes a row (a row with no overlap is a weak match, not a zero one), so the resume passes through untouched.
  const relaxed: OnboardingAnswers = {
    ...answers,
    roles: [],
    categories: [],
    preferredSkills: undefined,
  };
  const ranked = rankJobsByRecommendation(jobs, relaxed, now, { ...options, relaxRelevance: true });
  // No score gate here either: rankJobsByRecommendation already decided relevance, and a row is never absent from the
  // continuation because of the number it printed (owner, 13 Dec).
  return ranked;
}
