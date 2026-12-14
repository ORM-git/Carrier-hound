import { hasOnboardingAnswers, hasResumeSignals, scoreJobRecommendation, type OnboardingAnswers } from "./recommendations";
import { normalizeUserCountries } from "@/lib/countries";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import type { OnboardingResumeProfile } from "@/lib/onboarding/resumeProfile";
import { liftIntoBand, remapMatchScore } from "@/lib/matcher/scoring";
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
  /** A user_preferences row the caller already read. Must contain the display columns plus preferred_skills.
   * When the caller has also already loaded the resume profile it passes it here, and this builder issues no reads
   * at all; without that key it reads the profile itself, which is what every other caller keeps doing. */
  preloaded?: { row: any; resumeProfile?: OnboardingResumeProfile | null },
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
      resumeProfile: preloaded && "resumeProfile" in preloaded
        ? (preloaded.resumeProfile ?? null)
        : (isOnboardingStep2EnabledServer(env) ? await loadResumeProfileForRanking(db, userId) : null),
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
  if (raw === null) return null;
  // Owner, 14 Dec: a job he can see is not a zero match, so a row that computes below 40 prints a number in the 40-60
  // band instead. This is the one place a raw score becomes a wire score, so the lift happens here and only here;
  // clampMatchScore stays pure rounding, which is what keeps the number stable across the surfaces that clamp again.
  return liftIntoBand(remapMatchScore(raw));
}

// `level` is null when the reader has saved no seniority level: a part that was never set is not a 0% match, and the
// panel must say so rather than print a zero (owner, 13 Dec).
export interface MatchBreakdown {
  role: number; location: number; level: number | null; jobType: number; recency: number;
  /** The two parts of the total that are not preference parts. Null when that part was not measured at all. */
  resume?: number | null; preferredSkills?: number | null;
}
const BREAKDOWN_MAX = { role: 40, location: 30, level: 20, jobType: 10, recency: 5, resume: 15, preferredSkills: 6 } as const;

/**
 * The preference parts of the same score sharedDisplayScore returns, each as a whole % of its own maximum (role 40,
 * location/work model 30, level 20, job type 10, recency 5). Same inputs and the same non-paid stripping as
 * sharedDisplayScore, so a Free viewer's parts never read description, skills or salary. Null without saved answers.
 */
export function sharedDisplayBreakdown(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): MatchBreakdown | null {
  if (!answers) return null;
  const input = includePaidInputs ? row : { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  const b = scoreJobRecommendation(input, answers, now).breakdown;
  const pct = (part: number | undefined, max: number) => Math.max(0, Math.min(100, Math.round(((part ?? 0) / max) * 100)));
  return {
    role: pct(b.roleScore, BREAKDOWN_MAX.role), location: pct(b.locationScore, BREAKDOWN_MAX.location),
    // No saved level means the part was never measured, not that it scored zero: report it as unset.
    level: answers.experienceLevel ? pct(b.experienceScore, BREAKDOWN_MAX.level) : null,
    jobType: pct(b.jobTypeScore, BREAKDOWN_MAX.jobType), recency: pct(b.recencyScore, BREAKDOWN_MAX.recency),
    // The two components the panel used to leave out, which is why the ring could read 95 over tiles that summed to
    // 80.45 (owner report, 13 Dec). They are part of the same total, so they are part of the same breakdown: null when
    // the reader has no parsed resume / no saved preferred skills, because then the part was never measured.
    resume: typeof b.resumeScore === "number" ? pct(b.resumeScore, BREAKDOWN_MAX.resume) : null,
    preferredSkills: typeof b.preferredSkillsScore === "number" ? pct(b.preferredSkillsScore, BREAKDOWN_MAX.preferredSkills) : null,
  };
}
