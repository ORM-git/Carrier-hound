import { hasOnboardingAnswers, hasResumeSignals, scoreJobRecommendation, NO_FIT_GENERIC_FACTOR, type OnboardingAnswers } from "./recommendations";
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
  // Display mode: this number answers "how well does this row fit", not "is it eligible". A reject-only gate still
  // records its reason and still contributes nothing, but the parts that did fit are counted, so two rows that fail
  // the same gate no longer print the same number (owner, 12 Dec). Ranking never takes this path.
  return scoreJobRecommendation(input, answers, now, "display").score;
}

export function sharedDisplayScore(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): number | null {
  const raw = sharedRawScore(row, answers, includePaidInputs, now);
  return raw === null ? null : remapMatchScore(raw);
}

export interface MatchBreakdown {
  role: number; location: number; level: number; jobType: number; recency: number;
  /** Why a reject-only gate was hit, in the reader's words. Empty when nothing was gated. */
  reasons: string[];
}
const BREAKDOWN_MAX = { role: 40, location: 30, level: 20, jobType: 10, recency: 5 } as const;

/**
 * The preference parts of the same score sharedDisplayScore returns, each as a whole % of its own maximum (role 40,
 * location/work model 30, level 20, job type 10, recency 5). Same inputs and the same non-paid stripping as
 * sharedDisplayScore, so a Free viewer's parts never read description, skills or salary. Null without saved answers.
 */
export function sharedDisplayBreakdown(row: any, answers: OnboardingAnswers | null, includePaidInputs = true, now: number = Date.now()): MatchBreakdown | null {
  if (!answers) return null;
  const input = includePaidInputs ? row : { ...row, description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };
  // Display mode, the same mode sharedDisplayScore prints: the parts must explain the number on the card. Rank mode
  // here would show every tile as 0% next to a ring that says 42%, which is the same lie as the old floor.
  const scored = scoreJobRecommendation(input, answers, now, "display");
  const b = scored.breakdown;
  const pct = (part: number | undefined, max: number) => Math.max(0, Math.min(100, Math.round(((part ?? 0) / max) * 100)));
  // The ring damps the generic parts when nothing about the role, resume or preferred skills matched (see
  // NO_FIT_GENERIC_FACTOR), so the tiles have to show the damped points. Tiles that ignored it would read 0/60/50/50/50
  // next to a ring of 21%, which is the same disagreement as the old floor.
  const fitPoints = (b.roleScore ?? 0) + ((b as any).resumeScore ?? 0) + ((b as any).preferredSkillsScore ?? 0);
  const damp = fitPoints > 0 ? 1 : NO_FIT_GENERIC_FACTOR;
  return {
    role: pct(b.roleScore, BREAKDOWN_MAX.role), location: pct((b.locationScore ?? 0) * damp, BREAKDOWN_MAX.location), level: pct((b.experienceScore ?? 0) * damp, BREAKDOWN_MAX.level),
    jobType: pct((b.jobTypeScore ?? 0) * damp, BREAKDOWN_MAX.jobType), recency: pct((b.recencyScore ?? 0) * damp, BREAKDOWN_MAX.recency),
    reasons: scored.reasons,
  };
}
