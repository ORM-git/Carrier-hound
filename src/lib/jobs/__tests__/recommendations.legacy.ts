// Frozen copy of src/lib/jobs/recommendations.ts, kept ONLY as the reference implementation for
// rankingEquivalence.test.ts. Do not edit or import from app code.
//
// Re-frozen on 14 Dec 2026 at MATCH_SCORE_VERSION 6, for the resume-led scoring change of that day: with a parsed
// resume the Role tile is the resume's titles, the Experience tile is its years against the job's level band, and the
// Resume tile is its skills (0-33) and field (0-12); the saved preferences answer only the parts the resume does not
// cover, and the total is a weighted mix of the five tiles (role 30, resume 36, experience 16, location 12, job type
// 6) on a 30 base, plus recency and saved preferred skills. The previous freeze was at version 5 (the role-dominant
// formula). This file's job is to catch the next edit to the scorer that nobody mirrors here, so it is re-frozen
// whenever the formula changes on purpose - never edited to make a comparison pass.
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


import { isJobEligible, normalizeUserCountries, type NormalizedUserCountries } from "../eligibility";
import { isEarlyCareerJob, isDirectorTitle, parseExperienceLevels, CANONICAL_EXPERIENCE_LEVELS, type CanonicalExperienceLevel } from "../experienceLevels";
import { detectPayPeriod, parseSalary } from "../../salary/parser";
import { convertCurrency } from "../../salary/fx";
import type { CandidateProfile } from "../../resume/types";
import { skillKey } from "../skillKey";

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

export interface JobScoreBreakdown {
  roleScore: number;
  locationScore: number;
  experienceScore: number;
  jobTypeScore: number;
  recencyScore: number;
  /** 0 - 15 pts from the parsed resume (absent when the user has none). */
  resumeScore?: number;
  /** 0 - PREFERRED_SKILLS_MAX pts, only when preferred skills are saved. */
  preferredSkillsScore?: number;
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
    const re = typeof s === "string" ? termRegex(s) : null;
    if (re) skills.push({ skill: s, re });
  }
  // The resume's fields: its titles decide first (the classifier is title-shaped), then its skills, so a resume
  // whose titles are generic ("Consultant") still lands in a field through its tools.
  const fields = new Set<string>();
  for (const term of roleTerms) for (const f of fieldsForTitle(term)) fields.add(f);
  for (const { skill } of skills) for (const f of fieldsForTitle(skill)) fields.add(f);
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
// RESUME FIT (owner, 14 Dec)
//
// The owner's ask, after seeing how JobRight's score is built: the parsed resume - skills, experience, seniority,
// industry - compared against the job, with the saved preferences as the fallback for whatever the resume does not
// cover. The four parts below are that comparison. They feed the tiles the panel already draws, so a reader can see
// which part of the number came from the resume and which from their saved answers:
//   - titles  -> Role (0-40)
//   - years   -> Experience (0-20)
//   - skills  -> Resume tile (0-33 of it)
//   - field   -> Resume tile (the other 12)
// A part with no resume signal is not measured and its preference source answers instead; a part with a signal that
// matches nothing scores 0 and says so, rather than being quietly replaced by a preference score that would flatter
// the row.
// =============================================================================

export const RESUME_SKILLS_MAX = 33;
export const RESUME_INDUSTRY_MAX = 12;
/** The Resume tile's maximum: skills + field, which is what the panel labels "Resume". */
export const RESUME_PART_MAX = RESUME_SKILLS_MAX + RESUME_INDUSTRY_MAX;

/** The job's level, read from its title. Unknown or plain titles sit at "mid", the widest band. */
export function jobLevelBand(title: string): number {
  const t = (title || "").toLowerCase();
  if (/\b(director|vp|vice president|chief|cto|ceo|cfo|head of)\b/.test(t)) return 4;
  if (/\b(lead|staff|principal|architect|manager)\b/.test(t)) return 3;
  if (/\b(senior|sr\.?)\b/.test(t)) return 2;
  if (/\b(junior|jr\.?|intern|internship|entry|graduate|trainee|fresher)\b/.test(t)) return 0;
  return 1;
}

/** The reader's level, read from the years the resume parser counted. */
export function yearsBand(years: number): number {
  if (years < 1.5) return 0;
  if (years < 4) return 1;
  if (years < 8) return 2;
  if (years < 12) return 3;
  return 4;
}

/** Resume titles vs the job title, on the same tiers the saved-role path uses (40 / 32 / 20). */
function resumeTitlePoints(job: JobScoringCandidate, resume: PreparedResume | null): { points: number; reason?: string } {
  if (!resume || resume.roleTerms.length === 0) return { points: 0 };
  const title = (job.title || "").toLowerCase();
  const phraseIdx = resume.roleTermsLower.findIndex((r) => r.length >= 3 && title.includes(r));
  if (phraseIdx >= 0) {
    return { points: 40, reason: `Matches a role on your resume: "${resume.roleTerms[phraseIdx]}"` };
  }
  const hits = resume.tokenRes.filter((re) => re.test(title)).length;
  if (hits >= 2) return { points: 32, reason: "Job title shares several words with roles on your resume" };
  if (hits === 1) return { points: 20, reason: "Job title shares a word with roles on your resume" };
  return { points: 0 };
}

/**
 * Resume skills vs the job's skills. Most of the corpus carries no skills array, so the description is the usual
 * haystack; a job that does list skills is scored on the share of them the resume covers, which is the honest
 * denominator rather than a count that rewards a long skills list.
 */
function resumeSkillsPoints(job: JobScoringCandidate, resume: PreparedResume | null): { points: number; reason?: string } {
  if (!resume || resume.skills.length === 0) return { points: 0 };
  const jobSkills = Array.isArray(job.skills) ? job.skills.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0) : [];
  const resumeKeys = new Set(resume.skills.map((s) => skillKey(s.skill)).filter(Boolean));
  if (jobSkills.length > 0) {
    const listed = new Set(jobSkills.map((x) => skillKey(x)).filter(Boolean));
    let hit = 0;
    for (const k of listed) if (resumeKeys.has(k)) hit++;
    if (listed.size === 0) return { points: 0 };
    const points = Math.round(RESUME_SKILLS_MAX * Math.min(1, (hit / listed.size) * 1.5));
    return {
      points,
      ...(hit > 0 ? { reason: `Your resume covers ${hit} of this job's ${listed.size} listed skills` } : {}),
    };
  }
  const title = (job.title || "").toLowerCase();
  const description = typeof job.description === "string" ? job.description.slice(0, RESUME_DESCRIPTION_SCAN_CHARS) : "";
  const haystack = `${title} | ${description}`.toLowerCase();
  const matched: string[] = [];
  for (const { skill, re } of resume.skills) if (re.test(haystack)) matched.push(skill);
  const points = Math.min(RESUME_SKILLS_MAX, Math.round(matched.length * 4.5));
  return {
    points,
    ...(matched.length > 0 ? { reason: `Your resume's skills appear in this job: ${matched.slice(0, 3).join(", ")}` } : {}),
  };
}

/** Resume field vs the job's field/category: 12 for a title-field overlap, 8 when only the category agrees. */
function resumeIndustryPoints(job: JobScoringCandidate, resume: PreparedResume | null): { points: number; reason?: string } {
  if (!resume || resume.fields.size === 0) return { points: 0 };
  const titleFields = fieldsForTitle(job.title);
  const shared = Array.from(titleFields).filter((f) => resume.fields.has(f));
  if (shared.length > 0) {
    return { points: RESUME_INDUSTRY_MAX, reason: `Same field as your resume: ${shared[0]}` };
  }
  const categoryField = fieldForCategory(job.category);
  if (categoryField && resume.fields.has(categoryField)) {
    return { points: 8, reason: `Same industry as your resume: ${categoryField}` };
  }
  return { points: 0 };
}

/** Resume years vs the job's level band: same band 20, one off 14, two off 7, further apart 0. */
function resumeSeniorityPoints(job: JobScoringCandidate, resume: PreparedResume | null): { points: number; reason?: string } {
  if (!resume || resume.years === null) return { points: 0 };
  const distance = Math.abs(yearsBand(resume.years) - jobLevelBand(job.title || ""));
  const points = distance === 0 ? 20 : distance === 1 ? 14 : distance === 2 ? 7 : 0;
  return {
    points,
    ...(points > 0 ? { reason: `Your ${resume.years} years of experience fits this level` } : {}),
  };
}

// =============================================================================
// RELEVANCE GATE
// A job is only recommended when its title or field overlaps the user's target role, field or
// skills, whatever its numeric score (location/seniority/recency alone never qualify a job).
// =============================================================================

/** Title keywords per field. Used to classify job titles and user roles, and as SQL pre-filter terms. */
export const FIELD_TITLE_KEYWORDS: Record<string, string[]> = {
  engineering: [
    "software", "developer", "backend", "back-end", "back end", "frontend", "front-end", "front end",
    "full stack", "full-stack", "fullstack", "programmer", "sde", "swe", "devops", "sre", "site reliability",
    "platform engineer", "infrastructure engineer", "cloud engineer", "mobile engineer", "ios", "android",
    "qa engineer", "sdet", "test engineer", "automation engineer", "web developer", "firmware", "embedded",
    "security engineer", "application engineer", "software architect",
    "engineering manager", "member of technical staff",
  ],
  data: [
    "data scientist", "data analyst", "data engineer", "analytics", "business intelligence", "bi analyst",
    "bi developer", "machine learning", "ml engineer", "ai engineer", "data science", "statistician",
  ],
  design: ["designer", "ux", "user experience", "product design", "graphic design", "visual design", "interaction design"],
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

/**
 * Title nouns that name a generic role slot rather than a role.
 *
 * Owner, 14 Dec: a sales reader (SDR / BDR / Account Executive) scored "Accounts Executive - US Accounting" at 82
 * because "executive" and "account" are tokens of their own saved role, so a title from another field carried the role
 * term. These words are not role evidence on their own; they still count beside a real role token, which is the
 * difference between "Sales Executive" for a sales reader and "Accounts Executive" for the same reader.
 */
const ROLE_GENERIC_TITLE_NOUNS = new Set(["executive", "officer", "associate", "manager", "specialist"]);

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
  const skills = clean(answers.resumeProfile?.skills).filter((s) => s.length >= 3).slice(0, MAX_PROFILE_SKILLS);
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
  // Superset of every way isRelevantToProfile can pass a job
  const terms = new Set<string>();
  for (const f of Array.from(profile.fields)) {
    for (const k of [...(FIELD_TITLE_KEYWORDS[f] || []), ...(EXCLUSIVE_FIELD_KEYWORDS[f] || [])]) terms.add(safe(k));
  }
  if (profile.fields.has("engineering")) ["engineer", "engineering", "developer", "programmer", "technical"].forEach((t) => terms.add(t));
  for (const t of profile.roleTokens) terms.add(safe(t));
  for (const s of profile.skills.slice(0, MAX_PREFILTER_SKILLS)) terms.add(safe(s));
  const termList = Array.from(terms).filter((t) => t.length >= 2);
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
  now: number = Date.now()
): ScoredJobResult {
  return scorePrepared(job, prepareAnswers(answers), now);
}

function scorePrepared(job: JobScoringCandidate, p: PreparedAnswers, now: number): ScoredJobResult {
  if (p.userExpLevels.length < 2) return scorePreparedForLevel(job, p, now);
  // Several selected levels: any match counts. The job gets the result of its best-fitting level
  // (first level wins a tie, in canonical order), so card, detail and unlock scores stay equal.
  let best: ScoredJobResult | null = null;
  for (const level of p.userExpLevels) {
    const r = scorePreparedForLevel(job, { ...p, userExp: level, userExpLevels: [] }, now);
    if (!best || r.score > best.score) best = r;
  }
  return best as ScoredJobResult;
}

function scorePreparedForLevel(job: JobScoringCandidate, p: PreparedAnswers, now: number): ScoredJobResult {
  const { answers, userRemote, userExp, userLocations } = p;
  const reasons: string[] = [];
  const title = (job.title || "").toLowerCase();
  const category = (job.category || "").toLowerCase();
  const location = (job.location || "").toLowerCase();
  const country = (job.country || "").toLowerCase();
  const countryCode = (job.country_code || "").toLowerCase();
  const isRemote = isRemoteJob(job);
  const remoteScope = (job.remote_scope || job.remoteScope || "").toLowerCase();
  const jobType = (job.job_type || "").toLowerCase();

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
      job,
      score: 0,
      breakdown: {
        roleScore: 0,
        locationScore: 0,
        experienceScore: 0,
        jobTypeScore: 0,
        recencyScore: 0,
      },
      reasons: ["Seniority mismatch: Entry/Junior/Intern role for senior/lead seeker"],
    };
  }

  if (userExp === "director" && isJuniorOrEntry && !isDirectorTitle(job.title)) {
    return {
      job,
      score: 0,
      breakdown: {
        roleScore: 0,
        locationScore: 0,
        experienceScore: 0,
        jobTypeScore: 0,
        recencyScore: 0,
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
        job,
        score: 0,
        breakdown: {
          roleScore: 0,
          locationScore: 0,
          experienceScore: 0,
          jobTypeScore: 0,
          recencyScore: 0,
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
            job,
            score: 0,
            breakdown: {
              roleScore: 0,
              locationScore: 0,
              experienceScore: 0,
              jobTypeScore: 0,
              recencyScore: 0,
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

  // 1. ROLE & CATEGORY MATCHING (0 - 40 pts)
  //
  // Owner, 14 Dec: with a parsed resume, the Role tile is the resume's own titles against the job title - the same
  // tiers the saved-role path uses, so the tile means what it always meant and only its source changed. The saved
  // target roles are the fallback for a resume that carries no titles, which is what "the existing factors become
  // the fallback for what the resume does not cover" means here: per dimension, not all-or-nothing.
  let preferenceRoleScore = 0;
  const { userRoles, userCategories } = p;

  if (userRoles.length > 0) {
    let exactPhraseMatch = false;
    for (const [r, cleanR] of userRoles) {
      if (cleanR.length >= 3 && title.includes(cleanR)) {
        exactPhraseMatch = true;
        reasons.push(`Target role match: "${r}"`);
        break;
      }
    }

    if (exactPhraseMatch) {
      preferenceRoleScore = 40;
    } else {
      // A title that names another field cannot carry the role term on a shared word: "Accounts Payable" is finance,
      // and "account" is a token of the reader's own "Account Executive". The exact-phrase check above still runs, so a
      // real "Account Executive" posting keeps its 40; what stops counting is the field collision.
      const titleFields = fieldsForTitle(title);
      const readerFields = p.relevance?.fields;
      const offFieldTitle = Boolean(
        readerFields && readerFields.size > 0 && titleFields.size > 0 &&
        !Array.from(titleFields).some((f) => readerFields.has(f)),
      );
      let matchedTokens = 0;
      let matchedGeneric = 0;
      for (const t of p.roleTokens) {
        if (title.includes(t)) {
          if (ROLE_GENERIC_TITLE_NOUNS.has(t) || offFieldTitle) matchedGeneric++;
          else matchedTokens++;
        }
      }
      // A generic title noun never carries the role term alone; it adds only beside a real role token.
      if (matchedTokens > 0) matchedTokens += matchedGeneric;
      if (matchedTokens >= 2) {
        preferenceRoleScore = 32;
        reasons.push("Strong title keyword match");
      } else if (matchedTokens === 1) {
        preferenceRoleScore = 20;
        reasons.push("Title keyword match");
      }
    }
  }

  // Category match bonus if role didn't hit max 40
  if (preferenceRoleScore < 40 && userCategories.length > 0 && category) {
    if (userCategories.some((c) => c === category || category.includes(c))) {
      preferenceRoleScore = Math.min(40, preferenceRoleScore + 15);
      reasons.push(`Category match: ${category}`);
    }
  }

  // The resume's titles win when it has any; the saved roles answer only when it has none.
  const resumeTitle = resumeTitlePoints(job, p.resume);
  const roleScore = p.resume && p.resume.roleTerms.length > 0 ? resumeTitle.points : preferenceRoleScore;
  if (resumeTitle.reason) reasons.push(resumeTitle.reason);

  // 2. LOCATION & REMOTE WORK MODEL MATCHING (0 - 30 pts)
  let locationScore = 0;

  // Work model component (up to 20 pts)
  if (userRemote === "remote" || userRemote === "any") {
    if (isRemote) {
      locationScore += 20;
      reasons.push("Remote match");
      if (remoteScope === "worldwide" || location.includes("worldwide") || location.includes("global")) {
        locationScore += 5; // Worldwide bonus
      }
    } else if (userRemote === "any") {
      locationScore += 10;
    }
  } else if (userRemote === "hybrid") {
    if (remoteScope === "hybrid" || location.includes("hybrid")) {
      locationScore += 20;
      reasons.push("Hybrid match");
    } else if (isRemote) {
      locationScore += 10;
    }
  } else if (userRemote === "onsite") {
    if (!isRemote && (remoteScope === "onsite" || location.includes("onsite") || (!location.includes("remote") && location.length > 0))) {
      locationScore += 20;
      reasons.push("On-site match");
    }
  }

  // Region / Country component (up to 10 pts)
  if (userLocations.length > 0) {
    let countryMatched = false;
    for (const [loc, cleanLoc] of userLocations) {
      if (cleanLoc.includes("worldwide") || cleanLoc.includes("remote")) {
        if (isRemote) {
          countryMatched = true;
          break;
        }
      } else if (
        (country && (country.includes(cleanLoc) || cleanLoc.includes(country))) ||
        (countryCode && (countryCode === cleanLoc || cleanLoc.includes(countryCode))) ||
        location.includes(cleanLoc)
      ) {
        countryMatched = true;
        reasons.push(`Location match: ${loc}`);
        break;
      }
    }
    if (countryMatched) {
      locationScore = Math.min(30, locationScore + 10);
    }
  } else if (userRemote && isRemote) {
    locationScore = Math.min(30, locationScore + 5);
  }

  // 3. EXPERIENCE / SENIORITY LEVEL MATCHING (0 - 20 pts)
  let experienceScore = 0;

  if (userExp) {
    if (userExp === "entry" || userExp === "intern") {
      if (isJuniorOrEntry) {
        experienceScore = 20;
        reasons.push("Entry/Junior seniority match");
      } else if (!isSenior && !isLeadOrPrincipal) {
        experienceScore = 14;
      } else {
        experienceScore = 0;
      }
    } else if (userExp === "mid") {
      if (!isJuniorOrEntry && !isLeadOrPrincipal) {
        experienceScore = isSenior ? 8 : 20;
        if (!isSenior) reasons.push("Mid-level seniority match");
      } else if (isJuniorOrEntry) {
        experienceScore = 4;
      } else {
        experienceScore = 2;
      }
    } else if (userExp === "senior") {
      if (isSenior && !isLeadOrPrincipal) {
        experienceScore = 20;
        reasons.push("Senior role match");
      } else if (isLeadOrPrincipal) {
        experienceScore = 14;
      } else if (!isJuniorOrEntry) {
        experienceScore = 10;
      } else {
        experienceScore = 0;
      }
    } else if (userExp === "director") {
      if (isDirectorTitle(job.title)) {
        experienceScore = 20;
        reasons.push("Director/Executive role match");
      } else if (isLeadOrPrincipal || isSenior) {
        experienceScore = 12;
      } else if (!isJuniorOrEntry) {
        experienceScore = 6;
      } else {
        experienceScore = 0;
      }
    } else if (userExp === "lead") {
      if (isLeadOrPrincipal) {
        experienceScore = 20;
        reasons.push("Lead/Principal role match");
      } else if (isSenior) {
        experienceScore = 14;
      } else if (!isJuniorOrEntry) {
        experienceScore = 8;
      } else {
        experienceScore = 0;
      }
    }
  }

  // Resume years answer the Experience tile when the resume has them; the saved level answers only when it does not.
  const resumeSeniority = resumeSeniorityPoints(job, p.resume);
  if (p.resume && p.resume.years !== null) {
    experienceScore = resumeSeniority.points;
    if (resumeSeniority.reason) reasons.push(resumeSeniority.reason);
  }

  // 4. JOB TYPE / EMPLOYMENT TYPE MATCHING (0 - 10 pts)
  let jobTypeScore = 0;
  const { userJobTypes } = p;

  if (userJobTypes.length > 0) {
    if (userJobTypes.some((t) => jobType.includes(t) || t.includes(jobType))) {
      jobTypeScore = 10;
      reasons.push("Employment type match");
    } else if (userJobTypes.includes("full-time") && (jobType.includes("full") || !jobType || jobType === "job")) {
      jobTypeScore = 8;
    }
  }

  // 5. FRESHNESS RECENCY TIE-BREAKER (0 - 5 pts)
  const recencyScore = recencyPoints(job, now);

  // 6. RESUME TILE (0 - 45 pts: skills 0-33 + field 0-12, only when a parsed profile exists). Owner, 14 Dec: this is
  // no longer a bonus on top of a preferences formula - it is the largest single part of the number, beside the
  // resume's titles (Role) and years (Experience).
  const resumeSkills = resumeSkillsPoints(job, p.resume);
  const resumeIndustry = resumeIndustryPoints(job, p.resume);
  const resumeScore = resumeSkills.points + resumeIndustry.points;
  if (resumeSkills.reason) reasons.push(resumeSkills.reason);
  if (resumeIndustry.reason) reasons.push(resumeIndustry.reason);

  // 7. PREFERRED SKILLS (0 - PREFERRED_SKILLS_MAX pts). Ranking only: added after eligibility is decided on the base answers.
  const preferredSkillsScore = scorePreferredSkills(job.skills, p.preferredKeys);
  if (preferredSkillsScore > 0) reasons.push("Matches your preferred skills");

  // Seniority factor: the 100 cap swallows the small experience penalty, so titles far above a mid
  // seeker are scaled after the cap (entry seekers are already hard-filtered above).
  const seniorityFactor = Math.min(entrySeniorityFactor, userExp === "mid" ? seniorityFactorForMid(title) : 1);
  if (seniorityFactor < 1) reasons.push("Seniority well above preferred level");
  // A VP or Director title for a mid-level seeker is an eligibility rule, not a score: the row is not offered at all,
  // which is why it stays 0 here rather than reading the base. Damping applies to the partial factors below.
  if (seniorityFactor === 0) {
    return {
      job,
      score: 0,
      breakdown: { roleScore: 0, locationScore: 0, experienceScore: 0, jobTypeScore: 0, recencyScore: 0 },
      reasons: [...reasons, "Title far above your level"],
    };
  }
  // The five parts below are 40/30/20/10/5 points, so this sum runs on a 105-point scale before the cap. The UI
  // shows each part as a percentage of its own maximum and the ring as remapMatchScore(totalScore), which is why
  // a zero part and a high ring coexist. See the note on remapMatchScore.
  //
  // Owner, 14 Dec: role dominates, and the parts that are not role earn real credit only when they genuinely match.
  // The additive sum this replaces let an off-role row reach 65 points on location, seniority, job type and freshness
  // alone, which the old display curve then printed as 87% - an engineering job beside a marketing reader's own roles
  // at the same number. Weights: role 40, the other measured parts 18, an 11-point interaction so a row has to match
  // on both to climb. The ceiling is 99.
  //
  // What the weights are tuned to produce, measured on the real scorer:
  //   off-role, city + level + job type + freshness all match   43-48   (he asked for these in the 40s)
  //   off-role, the city matches and nothing else does           ~36     (never reaches 40 on city alone)
  //   off-role, nothing matches                                  ~30
  //   on-role, other parts weak                                  ~76
  //   on-role, other parts strong                                ~92-99
  // So a row cannot buy its way into the 40s with one matching dimension, and cannot reach the top without the role.
  // Owner, 14 Dec: the mix below is the resume-led one. Each tile contributes as a share of its own maximum, and the
  // weights put the resume where he asked for it - titles, skills, field and years together carry 82 of the 100
  // weighted points, the two preference tiles (location/work model, job type) carry 18. The resume parts are what a
  // reader cannot fake with a filter choice, which is why they lead.
  // The weights are renormalised over the parts that exist, so a reader with no resume is not silently capped: the
  // resume tile's 36 points are handed to the other four tiles instead of counting as a zero. That is the same rule
  // as the tiles themselves - a part with no source is not measured, so it does not drag the number down.
  const resumeWeight = p.resume ? 0.36 : 0;
  const weightTotal = 0.30 + resumeWeight + 0.16 + 0.12 + 0.06;
  const resumeMix =
    (0.30 * Math.min(1, roleScore / 40) +
      resumeWeight * Math.min(1, resumeScore / RESUME_PART_MAX) +
      0.16 * Math.min(1, experienceScore / 20) +
      0.12 * Math.min(1, locationScore / 30) +
      0.06 * Math.min(1, jobTypeScore / 10)) / weightTotal;
  // Freshness and saved preferred skills stay additive so neither is lost in the rounding: recency 0-5,
  // preferred skills 0-6. The ceiling is 30 + 62 + 5 + 6 = 103, clamped to 99 by remapMatchScore downstream.
  const blended = SCORE_BASE + 62 * resumeMix + recencyScore + preferredSkillsScore;
  // Seniority damping sits above the base, so a title far above the reader's level lowers the score without ever
  // reaching 0 - a director title used to multiply the whole total by 0 and print 0%.
  const totalScore = SCORE_BASE + (blended - SCORE_BASE) * seniorityFactor;

  return {
    job,
    score: totalScore,
    breakdown: {
      roleScore,
      locationScore,
      experienceScore,
      jobTypeScore,
      recencyScore,
      ...(p.resume ? { resumeScore } : {}),
      ...(p.preferredKeys.size ? { preferredSkillsScore } : {}),
    },
    reasons,
  };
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
  options?: { roleExceptions?: string[] }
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

    // With resume but no other onboarding answers: every job relevant to the resume stays eligible
    // (relevance gate only); resume match provides a soft score boost for ranking order.
    const relevance = prepareRelevance(answers);
    const resume = prepareResume(answers!.resumeProfile);
    const scored = jobs.filter((job) => isRelevantPrepared(job, relevance)).map((job) => ({
      job,
      score: scorePreparedResume(job, resume).score,
    }));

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
    // Must have positive score from base onboarding answers (resume never qualifies on its own).
    // A positive base score already passed the seniority and country hard filters (scorePrepared returns 0 on them).
    const baseScored = scorePrepared(job, baseHere, now);
    if (baseScored.score <= 0) continue;
    // The relevance gate also counts resume titles/skills, so it is checked on the full answers
    const fullScored = fullHere ? scorePrepared(job, fullHere, now) : baseScored;
    if (fullScored.score <= 0) continue;
    // Relevance decides what the ranked feed admits; the score only describes a row that is admitted. Those used to
    // be one thing - an off-role row scored 0 and the check above dropped it. The score no longer zeroes an off-role
    // row (it describes the match instead, see scoreJobRecommendation), so the admission rule is stated here, on the
    // same profile the score was built from, to keep the ranked feed's membership exactly as it was.
    if (!isRelevantPrepared(job, baseHere.relevance)) continue;
    if (fullHere && !isRelevantPrepared(job, fullHere.relevance)) continue;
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
  const relaxed: OnboardingAnswers = {
    ...answers,
    roles: [],
    categories: [],
    preferredSkills: undefined,
    resumeProfile: answers.resumeProfile
      ? { ...answers.resumeProfile, jobTitles: [], preferredRoles: [], skills: [] }
      : answers.resumeProfile,
  };
  const ranked = rankJobsByRecommendation(jobs, relaxed, now, options);
  // No score gate here either: rankJobsByRecommendation already decided relevance, and a row is never absent from the
  // continuation because of the number it printed (owner, 13 Dec).
  return ranked;
}
