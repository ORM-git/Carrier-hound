import { hasOnboardingAnswers, hasResumeSignals, scoreJobRecommendation, unstatedSidesFor, type OnboardingAnswers } from "./recommendations";
import { normalizeUserCountries } from "@/lib/countries";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import type { OnboardingResumeProfile } from "@/lib/onboarding/resumeProfile";
import { boostBelow80, remapResumeScore } from "@/lib/matcher/scoring";

export { boostBelow80 };
import { normalizeSkillList } from "./skillKey";
import { savedFeedConstraintsEnforcedFor } from "@/lib/preferences/feedConstraints";

/**
 * Saved preferred skills for ranking. Server flag CM_PREFERRED_SKILLS_RANKING=1 (owner decision) AND the column must
 * exist: a separate read, so a missing column (migration not applied) or any error is just "no preferred skills".
 * Free accounts never see a boost: skills are a paid scoring input and sharedDisplayScore strips them.
 */
export async function loadPreferredSkills(db: any, userId: string | null, env?: Record<string, any>): Promise<string[]> {
  if (!userId) return [];
  // Same contract as the capability: owner gate (saved constraints applied) AND the ranking flag.
  if (!preferredSkillsRankingOn(env)) return [];
  try {
    const { data, error } = await db.from("user_preferences").select("preferred_skills").eq("user_id", userId).maybeSingle();
    if (error) return [];
    return preferredSkillsFromRow(data, env);
  } catch {
    return [];
  }
}

/** The same flag gate and normalization as loadPreferredSkills, applied to a row already in hand. */
/**
 * One gate for the preferred-skills input: owner flag AND saved constraints enforced. Exported so a caller that wants to
 * hand a preloaded user_preferences row to loadDisplayScoreAnswers can tell whether that row also needs the
 * preferred_skills column, instead of guessing and silently dropping the input.
 */
export function preferredSkillsRankingOn(env?: Record<string, any>): boolean {
  const bound = typeof env?.CM_PREFERRED_SKILLS_RANKING === "string" && env.CM_PREFERRED_SKILLS_RANKING.trim() ? env.CM_PREFERRED_SKILLS_RANKING.trim() : undefined;
  const flag = bound ?? process.env.CM_PREFERRED_SKILLS_RANKING;
  return flag === "1" && savedFeedConstraintsEnforcedFor(env);
}

function preferredSkillsFromRow(row: any, env?: Record<string, any>): string[] {
  if (!preferredSkillsRankingOn(env)) return [];
  return normalizeSkillList(row?.preferred_skills);
}

/** Same saved profile for every list, single-job and unlock response. Never accepts another user's id from a request. */
export async function loadDisplayScoreAnswers(
  db: any,
  userId: string | null,
  env?: Record<string, any>,
  /** A user_preferences row the caller already read. Must contain the display columns plus preferred_skills.
   * When the caller has also already loaded the resume profile it passes it here, and this builder issues no reads
   * at all; without that key it reads the profile itself, which is what every other caller keeps doing. */
  preloaded?: { row: any; resumeProfile?: OnboardingResumeProfile | null },
): Promise<OnboardingAnswers | null> {
  if (!userId) return null;
  try {
    /* All three reads start together (20 Dec). They used to run one after another - preferences, then the resume
       doors, then the preferred skills - which cost about 244ms + 270ms + the skills read against the deadline
       fallback's 400ms cap, so on a cold isolate the fallback missed by a hair and composed a page with no scores on
       it. Started together they cost the slowest of the three, which fits inside the same cap with no change to the
       deadline and no extra latency for anyone. The order of the VALUES is unchanged: the row is still what the
       builder reads first, the resume still wins over nothing, and an unreadable preferences row still answers null. */
    const prefsRead = preloaded
      ? Promise.resolve({ data: preloaded.row, error: null as any })
      : db.from("user_preferences")
        .select("roles, experience_level, remote_preference, locations, employment_types, categories, min_salary, salary_currency")
        .eq("user_id", userId).maybeSingle();
    const resumeRead = preloaded && "resumeProfile" in preloaded
      ? Promise.resolve(preloaded.resumeProfile ?? null)
      : (isOnboardingStep2EnabledServer(env) ? loadResumeProfileForRanking(db, userId) : Promise.resolve(null));
    const skillsRead = preloaded
      ? Promise.resolve(preferredSkillsFromRow(preloaded.row, env))
      : loadPreferredSkills(db, userId, env);

    const [prefsResult, resumeProfile, preferredSkills] = await Promise.all([prefsRead, resumeRead, skillsRead]);
    if (prefsResult?.error) return null;
    const p: any = prefsResult?.data;
    const locations = Array.isArray(p?.locations) ? p.locations : [];
    const countries = normalizeUserCountries(locations);
    const answers: OnboardingAnswers = {
      roles: Array.isArray(p?.roles) ? p.roles : [], experienceLevel: p?.experience_level || null,
      remotePreference: p?.remote_preference || null, locations,
      employmentTypes: Array.isArray(p?.employment_types) ? p.employment_types : [],
      categories: Array.isArray(p?.categories) ? p.categories : [],
      minSalary: p?.min_salary == null ? null : Number(p.min_salary), salaryCurrency: p?.salary_currency || null,
      country: countries.names[0] || null, countryCode: countries.codes[0] || null,
      resumeProfile: resumeProfile ?? null,
    };
    if (preferredSkills.length) answers.preferredSkills = preferredSkills;
    return hasOnboardingAnswers(answers) || hasResumeSignals(answers.resumeProfile) ? answers : null;
  } catch { return null; }
}

/**
 * Owner, 14 Dec (second shape): the number is the resume compared against the job, so a reader with no parsed resume has no
 * number - not a zero, and not a preference score wearing a resume label. Returning null here is what makes the card show the
 * "add your resume to see your match" state instead of a percentage, and it also keeps the display floor lane honest: a raw 0
 * from a resume-less reader would otherwise be lifted to 50 by the restored curve and printed as a real match.
 */
/** Display score is separate from list ordering. Detail reloads must not switch to a different scoring algorithm. */
/** `now`: the response's reference instant, also passed to scoreInputRevision for the same row. */
export function sharedRawScore(row: any, answers: OnboardingAnswers | null, _includePaidInputs = true, now: number = Date.now()): number | null {
  if (!answers) return null;
  if (!hasResumeSignals(answers.resumeProfile)) return null;
  // Owner, 15 Dec: the number is the product's claim about fit, and the paywall is the skills list, not the arithmetic.
  // A Free card prints a percentage and never the posting's skills, so the comparison may use them. Stripping them here
  // is what made a Free feed a wall of identical percentages: with the only varying part hidden, the three parts a Free
  // reader kept (experience, seniority, industry) saturated together for every title-matched row, and the wall moved from
  // 99 to the Free ceiling rather than going away. Measured on his feed: 6 distinct values before this, 0 rows at 99.
  // The parameter stays in the signature because every caller passes it positionally; it no longer changes the number.
  return boostBelow80(scoreJobRecommendation(row, answers, now).score);
}

export function sharedDisplayScore(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): number | null {
  const raw = sharedRawScore(row, answers, includePaidInputs, now);
  return raw === null ? null : remapResumeScore(raw);
}

// Owner, 14 Dec (second shape): the panel's tiles are the four questions the score is made of - the resume against the
// job on skills, experience, seniority and industry. A part the job does not state is null, not 0: the tile reads "not
// stated" and the number was computed over the parts that were stated. Recency is the feed's tie-break only.
export interface MatchBreakdown {
  skills: number | null;
  experience: number | null;
  seniority: number | null;
  industry: number | null;
  recency: number;
  /**
   * For each part that is null, which side was silent - the job or the resume. Optional and absent when every part is
   * stated, so an old client reading a new response sees exactly what it saw before. The tile says "not stated by your
   * resume" or "not stated by this job" from this, never from a guess about the row.
   */
  unstated?: Partial<Record<"skills" | "experience" | "seniority" | "industry", "job" | "resume" | "plan">>;
}
// The four tile maxima, from SCORE_PART_MAX in recommendations.ts.
const BREAKDOWN_MAX = { skills: 35, experience: 30, seniority: 20, industry: 15, recency: 5 } as const;

/**
 * The preference parts of the same score sharedDisplayScore returns, each as a whole % of its own maximum (role 40,
 * location/work model 30, level 20, job type 10, recency 5). Same inputs and the same non-paid stripping as
 * sharedDisplayScore, so a Free viewer's parts never read description, skills or salary. Null without saved answers.
 */
export function sharedDisplayBreakdown(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): MatchBreakdown | null {
  if (!answers) return null;
  // No resume, no number, so no breakdown either: four "not stated" tiles under nothing is a worse answer than the
  // add-a-resume state the card and detail already have.
  if (!hasResumeSignals(answers.resumeProfile)) return null;
  const input = includePaidInputs ? row : { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  const b = scoreJobRecommendation(input, answers, now, { paidInputsStripped: !includePaidInputs }).breakdown;
  const pct = (part: number | undefined, max: number) => Math.max(0, Math.min(100, Math.round(((part ?? 0) / max) * 100)));
  return {
    skills: b.stated.skills ? pct(b.skillsScore, BREAKDOWN_MAX.skills) : null,
    experience: b.stated.experience ? pct(b.experienceScore, BREAKDOWN_MAX.experience) : null,
    seniority: b.stated.seniority ? pct(b.seniorityScore, BREAKDOWN_MAX.seniority) : null,
    industry: b.stated.industry ? pct(b.industryScore, BREAKDOWN_MAX.industry) : null,
    recency: pct(b.recencyScore, BREAKDOWN_MAX.recency),
    ...(Object.keys(unstatedSidesFor(b)).length > 0 ? { unstated: unstatedSidesFor(b) } : {}),
  };
}
