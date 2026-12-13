import { hasOnboardingAnswers, hasResumeSignals, scoreJobRecommendation, type OnboardingAnswers } from "./recommendations";
import { normalizeUserCountries } from "@/lib/countries";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import { remapMatchScore, scoreInputRevision } from "@/lib/matcher/scoring";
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

/**
 * The preference parts of the same score sharedDisplayScore returns, each as a whole % of its own maximum (role 40,
 * location/work model 30, level 20, job type 10, recency 5). Same inputs and the same non-paid stripping as
 * sharedDisplayScore, so a Free viewer's parts never read description, skills or salary. Null without saved answers.
 */
export function sharedDisplayBreakdown(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): MatchBreakdown | null {
  if (!answers) return null;
  const input = includePaidInputs ? row : stripPaidInputs(row);
  return breakdownFrom(scoreJobRecommendation(input, answers, now).breakdown);
}

/** The non-paid view of a row: what a Free viewer's score is allowed to read. */
function stripPaidInputs(row: any) {
  return { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
}

/** The five parts as whole percentages of their own maxima. Shared by the breakdown helper and the stamp. */
function breakdownFrom(b: ReturnType<typeof scoreJobRecommendation>["breakdown"]): MatchBreakdown {
  const pct = (part: number | undefined, max: number) => Math.max(0, Math.min(100, Math.round(((part ?? 0) / max) * 100)));
  return {
    role: pct(b.roleScore, BREAKDOWN_MAX.role), location: pct(b.locationScore, BREAKDOWN_MAX.location), level: pct(b.experienceScore, BREAKDOWN_MAX.level),
    jobType: pct(b.jobTypeScore, BREAKDOWN_MAX.jobType), recency: pct(b.recencyScore, BREAKDOWN_MAX.recency),
  };
}

/**
 * The one place a response stamps a row's score, its parts and their revision.
 *
 * The property this makes structural: one instant per response. The static guard (#1977) checks that scoring calls
 * receive their instant as an argument, which cannot see an instant read outside a scoring call - a route computing
 * `Date.now()` twice still passes it. So the stamping lives here, where the instant is an argument and there is no
 * clock in scope to read a second time. A route that computes any of the three inline has left the seam.
 *
 * `instant` is the response's reference instant: the same value a route passes to the query windows it builds, so the
 * rows it returns and the numbers it stamps them with describe the same moment.
 */
export function stampRow(row: any, answers: OnboardingAnswers | null, includePaidInputs: boolean, instant: number) {
  // ONE scoring pass, threaded into both score outputs. This used to call sharedDisplayScore and
  // sharedDisplayBreakdown, each of which calls scoreJobRecommendation again on the same row and inputs, so a stamp
  // cost three passes and the search route's list branches stamped twice per row - six passes where one is enough.
  // The values are identical by construction: matchScore is remapMatchScore(raw) and the breakdown is the same
  // percentages of the same breakdown object, which is exactly what those two helpers computed.
  const scored = answers ? scoreJobRecommendation(includePaidInputs ? row : stripPaidInputs(row), answers, instant) : null;
  return {
    scoreRevision: scoreInputRevision(row, includePaidInputs, instant),
    matchScore: scored === null ? null : remapMatchScore(scored.score),
    matchBreakdown: scored === null ? null : breakdownFrom(scored.breakdown),
  };
}
