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
import { skillKey } from "./skillKey";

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
  return {
    roleTerms,
    roleTermsLower: roleTerms.map((r) => r.toLowerCase().trim()),
    tokenRes: termRegexes(extractRoleTokens(roleTerms).filter((t) => t.length >= 3 && !t.includes(" "))),
    skills,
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
  "program-management": ["program manager", "project manager", "technical program", "tpm", "scrum master", "delivery manager", "pmo"],
  marketing: [
    "marketing", "marketer", "growth", "seo", "sem", "content", "brand", "social media", "communications", "copywriter",
    "demand generation", "campaign", "public relations", "community manager",
  ],
  sales: ["sales", "account executive", "business development", "sdr", "bdr", "account manager", "partnerships"],
  // Role nouns only: "financial" / "finance" alone are domain words ("Account Executive - Financial Services")
  finance: [
    "financial analyst", "finance analyst", "finance manager", "finance director", "head of finance", "finance business partner",
    "strategic finance", "financial planning", "financial controller", "financial reporting", "corporate finance",
    "accountant", "accounting", "controller", "fp&a", "auditor", "audit", "tax", "treasury", "bookkeeper", "payroll",
    "credit analyst", "risk analyst", "investment analyst", "actuary", "actuarial", "accounts payable", "accounts receivable", "cfo",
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
 * SQL pre-filter for the candidate pool: a superset of the jobs the relevance gate can pass, so the
 * pool is "latest N relevant jobs" instead of "latest N jobs". Null when the gate is open (no signals).
 * Terms are plain words safe for PostgREST ilike (no %_(),"'`;\\$* characters).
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
  const parts = termList.map((t) => `title.ilike.%${t}%`);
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

/**
 * Graded role credit (owner, 13 Dec). A title used to earn 40 points for a saved-role match, 32 for two tokens, 20
 * for one and 0 for none - which is why a feed read as two answers, one low cluster and one high, with nothing
 * between. The title's share of the saved role now pays in proportion, and a third of the part rides on how much of
 * the job's skill list the reader actually has, so two "Software Engineer" rows asking for different stacks no longer
 * score the same.
 */
export const ROLE_TITLE_WEIGHT = 0.7;
export const ROLE_SKILL_WEIGHT = 0.3;
export const ROLE_MAX_POINTS = 40;

/**
 * How much of the profile exists to judge a row against (owner, 13 Dec). A reader who supplied roles, level and
 * location - no skills, no resume - saw the same 90s as a reader who supplied everything, because the parts they
 * could not match were worth nothing and the parts they could were worth everything. A score is a claim about fit;
 * with half the profile missing the honest claim is weaker. This scales what a row can earn by how much of the
 * profile exists, and it is not a penalty for having no resume - it is what we actually know.
 */
export const PROFILE_DEPTH_MIN = 0.55;

function present(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "string") return v.trim().length > 0;
  return Boolean(v);
}

export function profileDepthFactor(a: {
  roles?: unknown; experienceLevel?: unknown; locations?: unknown; country?: unknown;
  remotePreference?: unknown; employmentTypes?: unknown; skills?: unknown; resumeProfile?: unknown;
}): number {
  // Deliberately does NOT read resumeProfile: the ranked path scores a row against a base variant that drops the
  // resume so it cannot qualify a row on its own, and if the depth factor counted it the same reader would score
  // differently depending on which variant scored them. A reader's depth must be a property of the reader.
  const signals = [
    present(a.roles), present(a.experienceLevel), present(a.locations) || present(a.country),
    present(a.remotePreference), present(a.employmentTypes), present(a.skills),
  ];
  const supplied = signals.filter(Boolean).length;
  return PROFILE_DEPTH_MIN + (1 - PROFILE_DEPTH_MIN) * (supplied / signals.length);
}

/** 0..1: how much of the job's skill list the reader actually has. 0 when either side is empty. */
export function skillOverlapCoverage(job: { skills?: unknown } & Record<string, unknown>, userSkills: readonly string[]): number {
  const jobSkills = Array.isArray(job.skills)
    ? job.skills.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase().trim()).filter(Boolean)
    : [];
  const user = new Set(userSkills.map((x) => x.toLowerCase().trim()).filter(Boolean));
  if (jobSkills.length === 0 || user.size === 0) return 0;
  // Share of the JOB'S stack the reader has. Dividing by the smaller side would let a reader with one matching
  // skill earn full coverage against a five-skill job.
  return Math.min(1, jobSkills.filter((x) => user.has(x)).length / jobSkills.length);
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
/**
 * Display-only looseness (owner, 11 Dec: "Experience level skill and industry experience ke hisab se thoda loose karke
 * marking me"). The seniority rejections below are eligibility decisions: they take a row out of the ranking
 * entirely, which is right for ordering. They are the wrong thing to print, because a row that fits on role, location
 * and skills still reads as a flat floor next to a row that fits on nothing. With `loosenSeniority` set the same row
 * keeps its fit score and takes a penalty instead. Ranking never sets it; only the display path does.
 */
export interface ScoreOptions {
  /** Display path only: replace the four seniority rejections with a penalty. Country, salary and relevance stay hard. */
  loosenSeniority?: boolean;
}

/** How hard a seniority mismatch pushes a row down when it is shown rather than dropped. */
export const SENIORITY_MISMATCH_PENALTY = 0.35;
/** The mid-level executive factor (0 = exclude) becomes this when the row is shown rather than dropped. */
export const SENIORITY_STRETCH_FACTOR = 0.55;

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
  options: ScoreOptions = {}
): ScoredJobResult {
  return scorePrepared(job, prepareAnswers(answers), now, options);
}

function scorePrepared(job: JobScoringCandidate, p: PreparedAnswers, now: number, options: ScoreOptions = {}): ScoredJobResult {
  if (p.userExpLevels.length < 2) return scorePreparedForLevel(job, p, now, options);
  // Several selected levels: any match counts. The job gets the result of its best-fitting level
  // (first level wins a tie, in canonical order), so card, detail and unlock scores stay equal.
  let best: ScoredJobResult | null = null;
  for (const level of p.userExpLevels) {
    const r = scorePreparedForLevel(job, { ...p, userExp: level, userExpLevels: [] }, now, options);
    if (!best || r.score > best.score) best = r;
  }
  return best as ScoredJobResult;
}

function scorePreparedForLevel(job: JobScoringCandidate, p: PreparedAnswers, now: number, options: ScoreOptions = {}): ScoredJobResult {
  const { answers, userRemote, userExp, userLocations } = p;
  const loosen = options.loosenSeniority === true;
  // 1 normally; the mismatch penalty when a seniority rejection is shown instead of dropped.
  let seniorityPenalty = 1;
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

  if ((userExp === "entry" || userExp === "intern") && (isSenior || isLeadOrPrincipal) && !loosen) {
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
      reasons: ["Seniority mismatch: Senior/Staff/Lead role for entry-level seeker"],
    };
  }

  if ((userExp === "senior" || userExp === "lead") && isJuniorOrEntry && !loosen) {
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

  if (userExp === "director" && isJuniorOrEntry && !isDirectorTitle(job.title) && !loosen) {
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

  if (loosen && (
    ((userExp === "entry" || userExp === "intern") && (isSenior || isLeadOrPrincipal))
    || ((userExp === "senior" || userExp === "lead") && isJuniorOrEntry)
    || (userExp === "director" && isJuniorOrEntry && !isDirectorTitle(job.title))
  )) {
    seniorityPenalty = SENIORITY_MISMATCH_PENALTY;
    reasons.push("Seniority mismatch: shown with a penalty instead of hidden");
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

  // 5. Relevance gate: no overlap with the user's target role, field or skills means not recommended,
  // however well location, seniority or recency score.
  if (!isRelevantPrepared(job, p.relevance)) {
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
      reasons: ["Not relevant: no overlap with your target role, field or skills"],
    };
  }

  // --- DETERMINISTIC SCORING (For Qualifying Roles) ---

  // 1. ROLE & CATEGORY MATCHING (0 - 40 pts)
  let roleScore = 0;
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

    // Graded, not all-or-nothing: the title's share of the saved role, plus how much of the job's stack the reader
    // has. A row that matches on both earns the full 40; a row that matches on the name alone earns the title share.
    let matchedTokens = 0;
    for (const t of p.roleTokens) {
      if (title.includes(t)) matchedTokens++;
    }
    const titleCoverage = exactPhraseMatch ? 1 : p.roleTokens.length > 0 ? Math.min(1, matchedTokens / p.roleTokens.length) : 0;
    const answersSkills = (answers as { skills?: unknown }).skills;
    const userSkillsForRole = [
      ...(Array.isArray(answersSkills) ? (answersSkills as string[]) : []),
      ...((answers.resumeProfile?.skills as string[] | undefined) ?? []),
    ];
    const skillCoverage = skillOverlapCoverage(job as any, userSkillsForRole);
    roleScore = Math.round(ROLE_MAX_POINTS * (ROLE_TITLE_WEIGHT * titleCoverage + ROLE_SKILL_WEIGHT * skillCoverage));
    if (!exactPhraseMatch) {
      if (titleCoverage >= 0.66) reasons.push("Strong title keyword match");
      else if (titleCoverage > 0) reasons.push("Title keyword match");
    }
  }

  // Category match bonus if role didn't hit max 40
  if (roleScore < 40 && userCategories.length > 0 && category) {
    if (userCategories.some((c) => c === category || category.includes(c))) {
      roleScore = Math.min(40, roleScore + 15);
      reasons.push(`Category match: ${category}`);
    }
  }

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

  // 6. RESUME / LINKEDIN PDF BOOST (0 - 15 pts, only when a parsed profile exists)
  const resume = scorePreparedResume(job, p.resume);
  reasons.push(...resume.reasons);

  // 7. PREFERRED SKILLS (0 - PREFERRED_SKILLS_MAX pts). Ranking only: added after eligibility is decided on the base answers.
  const preferredSkillsScore = scorePreferredSkills(job.skills, p.preferredKeys);
  if (preferredSkillsScore > 0) reasons.push("Matches your preferred skills");

  // Seniority factor: the 100 cap swallows the small experience penalty, so titles far above a mid
  // seeker are scaled after the cap (entry seekers are already hard-filtered above).
  const rawSeniorityFactor = userExp === "mid" ? seniorityFactorForMid(title) : 1;
  const seniorityFactor = rawSeniorityFactor === 0 && loosen ? SENIORITY_STRETCH_FACTOR : rawSeniorityFactor;
  if (seniorityFactor < 1) reasons.push(rawSeniorityFactor === 0 && loosen ? "Seniority well above preferred level: shown with a penalty instead of hidden" : "Seniority well above preferred level");
  // The five parts below are 40/30/20/10/5 points, so this sum runs on a 105-point scale before the cap. The UI
  // shows each part as a percentage of its own maximum and the ring as remapMatchScore(totalScore), which is why
  // a zero part and a high ring coexist. See the note on remapMatchScore.
  const rawTotal =
    Math.min(100, roleScore + locationScore + experienceScore + jobTypeScore + recencyScore + resume.score + preferredSkillsScore) * seniorityFactor * seniorityPenalty;
  // What we know about the reader decides how strong a claim we can make about the fit.
  const totalScore = rawTotal * profileDepthFactor(answers);

  return {
    job,
    score: totalScore,
    breakdown: {
      roleScore,
      locationScore,
      experienceScore,
      jobTypeScore,
      recencyScore,
      ...(p.resume ? { resumeScore: resume.score } : {}),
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
  return hasOnboardingAnswers(relaxed)
    ? ranked.filter((job) => (job.matchScore ?? job._matchScore ?? 0) > 0)
    : ranked;
}
