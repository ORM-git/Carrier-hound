import { hasOnboardingAnswers, hasResumeSignals, scoreJobRecommendation, type OnboardingAnswers } from "./recommendations";
import { normalizeUserCountries } from "@/lib/countries";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import { remapMatchScore } from "@/lib/matcher/scoring";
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
  const bound = typeof env?.CM_PREFERRED_SKILLS_RANKING === "string" && env.CM_PREFERRED_SKILLS_RANKING.trim() ? env.CM_PREFERRED_SKILLS_RANKING.trim() : undefined;
  const flag = bound ?? process.env.CM_PREFERRED_SKILLS_RANKING;
  if (flag !== "1" || !savedFeedConstraintsEnforcedFor(env)) return [];
  try {
    const { data, error } = await db.from("user_preferences").select("preferred_skills").eq("user_id", userId).maybeSingle();
    if (error) return [];
    return preferredSkillsFromRow(data, env);
  } catch {
    return [];
  }
}

/** The same flag gate and normalization as loadPreferredSkills, applied to a row already in hand. */
function preferredSkillsFromRow(row: any, env?: Record<string, any>): string[] {
  const bound = typeof env?.CM_PREFERRED_SKILLS_RANKING === "string" && env.CM_PREFERRED_SKILLS_RANKING.trim() ? env.CM_PREFERRED_SKILLS_RANKING.trim() : undefined;
  const flag = bound ?? process.env.CM_PREFERRED_SKILLS_RANKING;
  if (flag !== "1" || !savedFeedConstraintsEnforcedFor(env)) return [];
  return normalizeSkillList(row?.preferred_skills);
}

/** Same saved profile for every list, single-job and unlock response. Never accepts another user's id from a request. */
export async function loadDisplayScoreAnswers(
  db: any,
  userId: string | null,
  env?: Record<string, any>,
  /** A user_preferences row the caller already read. Must contain the display columns plus preferred_skills. */
  preloaded?: { row: any },
): Promise<OnboardingAnswers | null> {
  if (!userId) return null;
  try {
    let p: any;
    if (preloaded) {
      p = preloaded.row;
    } else {
      const { data, error } = await db.from("user_preferences")
        .select("roles, experience_level, remote_preference, locations, employment_types, categories, min_salary, salary_currency")
        .eq("user_id", userId).maybeSingle();
      if (error) return null;
      p = data;
    }
    const locations = Array.isArray(p?.locations) ? p.locations : [];
    const countries = normalizeUserCountries(locations);
    const answers: OnboardingAnswers = {
      roles: Array.isArray(p?.roles) ? p.roles : [], experienceLevel: p?.experience_level || null,
      remotePreference: p?.remote_preference || null, locations,
      employmentTypes: Array.isArray(p?.employment_types) ? p.employment_types : [],
      categories: Array.isArray(p?.categories) ? p.categories : [],
      minSalary: p?.min_salary == null ? null : Number(p.min_salary), salaryCurrency: p?.salary_currency || null,
      country: countries.names[0] || null, countryCode: countries.codes[0] || null,
      resumeProfile: isOnboardingStep2EnabledServer(env) ? await loadResumeProfileForRanking(db, userId) : null,
    };
    const preferredSkills = preloaded ? preferredSkillsFromRow(p, env) : await loadPreferredSkills(db, userId, env);
    if (preferredSkills.length) answers.preferredSkills = preferredSkills;
    return hasOnboardingAnswers(answers) || hasResumeSignals(answers.resumeProfile) ? answers : null;
  } catch { return null; }
}

/** Display score is separate from list ordering. Detail reloads must not switch to a different scoring algorithm. */
/** `now`: the response's reference instant, also passed to scoreInputRevision for the same row. */
export function sharedRawScore(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): number | null {
  if (!answers) return null;
  const input = includePaidInputs ? row : { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  return scoreJobRecommendation(input, answers, now).score;
}

export function sharedDisplayScore(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): number | null {
  const raw = sharedRawScore(row, answers, includePaidInputs, now);
  return raw === null ? null : remapMatchScore(raw);
}

export interface MatchBreakdown { role: number; location: number; level: number; jobType: number; recency: number }
const BREAKDOWN_MAX = { role: 40, location: 30, level: 20, jobType: 10, recency: 5 } as const;

const breakdownPct = (part: number | undefined, max: number) =>
  Math.max(0, Math.min(100, Math.round(((part ?? 0) / max) * 100)));

/**
 * The printed score AND the parts it is made of, from one scoring pass.
 *
 * The card's label has to follow the role part (owner, 13 Dec: a BrowserStack "Engineering Manager" card in a
 * Design & UX list read 73% GOOD MATCH while its own breakdown said Role 0% - location, job type and recency had
 * carried the total). Asking for the parts separately would score the same row twice on the feed's hot path, so
 * the pair comes back together.
 */
export function sharedDisplayScoreWithBreakdown(
  row: any,
  answers: OnboardingAnswers | null,
  includePaidInputs = true,
  now: number = Date.now(),
): { score: number | null; breakdown: MatchBreakdown | null } {
  if (!answers) return { score: null, breakdown: null };
  const input = includePaidInputs ? row : { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  const scored = scoreJobRecommendation(input, answers, now);
  const b = scored.breakdown;
  return {
    score: remapMatchScore(scored.score),
    breakdown: {
      role: breakdownPct(b.roleScore, BREAKDOWN_MAX.role),
      location: breakdownPct(b.locationScore, BREAKDOWN_MAX.location),
      level: breakdownPct(b.experienceScore, BREAKDOWN_MAX.level),
      jobType: breakdownPct(b.jobTypeScore, BREAKDOWN_MAX.jobType),
      recency: breakdownPct(b.recencyScore, BREAKDOWN_MAX.recency),
    },
  };
}

/**
 * The preference parts of the same score sharedDisplayScore returns, each as a whole % of its own maximum (role 40,
 * location/work model 30, level 20, job type 10, recency 5). Same inputs and the same non-paid stripping as
 * sharedDisplayScore, so a Free viewer's parts never read description, skills or salary. Null without saved answers.
 */
export function sharedDisplayBreakdown(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): MatchBreakdown | null {
  if (!answers) return null;
  const input = includePaidInputs ? row : { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  const b = scoreJobRecommendation(input, answers, now).breakdown;
  return {
    role: breakdownPct(b.roleScore, BREAKDOWN_MAX.role), location: breakdownPct(b.locationScore, BREAKDOWN_MAX.location), level: breakdownPct(b.experienceScore, BREAKDOWN_MAX.level),
    jobType: breakdownPct(b.jobTypeScore, BREAKDOWN_MAX.jobType), recency: breakdownPct(b.recencyScore, BREAKDOWN_MAX.recency),
  };
}

/**
 * Which answers the recommended feed prints with: the display answers when they exist, else the raw onboarding
 * answers when the request is personalized or the profile carries resume signals. Named because it is a decision,
 * not a coincidence of an inline `||`: search and the Pro detail route never fall back this way, and a test that
 * pinned the old inline expression failed on a refactor while passing on a deletion.
 */
export function displayAnswersForFeed<T>(
  displayAnswers: T | null | undefined,
  answers: T | null | undefined,
  personalized: boolean,
  hasResumeSignals: boolean,
): T | null {
  return (displayAnswers || ((personalized || hasResumeSignals) ? answers : null)) as T | null;
}
