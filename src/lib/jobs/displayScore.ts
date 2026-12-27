import { hasOnboardingAnswers, hasResumeSignals, partSharesFor, scoreJobRecommendation, unstatedSidesFor, type OnboardingAnswers, type ScoreShadow } from "./recommendations";
import { normalizeUserCountries } from "@/lib/countries";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import type { OnboardingResumeProfile } from "@/lib/onboarding/resumeProfile";
import { boostBelow80, displaySumScore } from "@/lib/matcher/scoring";

export { boostBelow80 };
import { normalizeSkillList } from "./skillKey";
import { SHARE_KEYS, statedFactorCount } from "./shareKeys";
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
export function sharedRawScore(
  row: any,
  answers: OnboardingAnswers | null,
  _includePaidInputs = true,
  now: number = Date.now(),
  shadow?: { shadow: ScoreShadow; index: number }
): number | null {
  if (!answers) return null;
  if (!hasResumeSignals(answers.resumeProfile)) return null;
  // Owner, 15 Dec: the number is the product's claim about fit, and the paywall is the skills list, not the arithmetic.
  // A Free card prints a percentage and never the posting's skills, so the comparison may use them. Stripping them here
  // is what made a Free feed a wall of identical percentages: with the only varying part hidden, the three parts a Free
  // reader kept (experience, seniority, industry) saturated together for every title-matched row, and the wall moved from
  // 99 to the Free ceiling rather than going away. Measured on his feed: 6 distinct values before this, 0 rows at 99.
  // The parameter stays in the signature because every caller passes it positionally; it no longer changes the number.
  // The ordering key, and the number the parts add up to: the raw resume score, with no display curve on it. It used to
  // carry boostBelow80, which was monotone and so left the ORDER unchanged - but it made the feed sort by a value that
  // no longer appears anywhere, and the rule is that a card prints the number the sort used (owner, 12 Dec).
  return scoreJobRecommendation(row, answers, now, shadow ? { shadow: shadow.shadow, shadowIndex: shadow.index } : undefined).score;
}

/**
 * The number a card prints: the sum of the parts its explanation shows, and nothing else (owner, 21 Dec, option (a)).
 *
 * This used to be `remapResumeScore(boostBelow80(raw))`, two display curves over a total the breakdown did not follow,
 * which is how a card could read 93% and expand to a single "industry 100%" line: industry alone is 12 points of the
 * mix, so no arithmetic over the parts reached 93. The curve is gone from the number; `displaySumScore` keeps only the
 * three rules that survive (never 0, never a decimal, cap 99) and the display minimum for a row the scorer rejects.
 * `sharedRawScore` stays as the ordering key and is monotone with this, so the feed still sorts by the number it prints.
 */
export function sharedDisplayScore(row: any, answers: OnboardingAnswers | null, _includePaidInputs = true, now: number = Date.now()): number | null {
  if (!answers) return null;
  if (!hasResumeSignals(answers.resumeProfile)) return null;
  return displaySumScore(scoreJobRecommendation(row, answers, now).score);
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
  /**
   * Each part's share of the headline number, in points of the 0-99 scale, as whole numbers that add up to it.
   * Owner, 21 Dec (option (a)): the card draws its bars from these, so the bars add up to the number above them and a
   * reader can check the arithmetic. Absent on a row served before this shape, and on a row with no number.
   */
  shares?: { skills: number; experience: number; seniority: number; industry: number; /** Points the title earned; only on a row that has them. */ role?: number };
  /** Parts whose share is the scorer's credit for a part the posting does not state, rather than a measurement. */
  credited?: Partial<Record<"skills" | "experience" | "seniority" | "industry", true>>;
  /**
   * How many of the four factors this row actually stated, 0-4 (27 Dec 2026). The card prints it beside the number, the
   * detail prints it beside the same number, and the feed's tie-break reads it, so all three come from this one field
   * rather than from three readings of `credited`. Computed by shareKeys.statedFactorCount, the naming module.
   * Optional like `shares` and `unstated`: absent on a row served before this shape, and the surfaces print nothing
   * rather than a count they invented.
   */
  statedFactors?: number;
  /**
   * True when the printed number is the display minimum (ZERO_MATCH_DISPLAY) and the parts add up to less than it - the
   * scorer measured nothing, or measured a little. The surface printing it must mark the number as a minimum, so a
   * reader is never shown 35 as though the parts had added up to it. The parts still carry the measurement.
   */
  floorApplied?: boolean;
}
// The four tile maxima, from SCORE_PART_MAX in recommendations.ts.
const BREAKDOWN_MAX = { skills: 35, experience: 30, seniority: 20, industry: 15, recency: 5 } as const;

// The key list lives in its own module: a client component importing it from here would drag the ranking and resume
// graph into the browser bundle, and the allow-list boundary cell says so. Re-exported for the server-side callers.
export { SHARE_KEYS, SHARE_LABELS } from "./shareKeys";
/**
 * The per-part shares as whole numbers that add up to `total`: floor each, then hand the leftover points to the parts
 * with the largest remainders. Rounding each part on its own would leave the bars a point away from the number, which
 * is the one thing these bars exist to prevent.
 */
function wholeShares(raw: Partial<Record<(typeof SHARE_KEYS)[number], number>>, total: number): NonNullable<MatchBreakdown["shares"]> {
  const values = SHARE_KEYS.map((k) => Math.max(0, raw[k] ?? 0));
  const floored = values.map((v) => Math.floor(v));
  let leftover = total - floored.reduce((n, v) => n + v, 0);
  const byRemainder = values.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of byRemainder) {
    if (leftover <= 0) break;
    floored[i] += 1;
    leftover -= 1;
  }
  return { skills: floored[0], experience: floored[1], seniority: floored[2], industry: floored[3], ...(raw.role ? { role: floored[4] } : {}) };
}

/**
 * The parts of the same score sharedDisplayScore returns - skills, experience, seniority and industry, each as a whole
 * % of its own maximum (35, 30, 20, 15), plus recency. Null without saved answers.
 *
 * ONE INPUT (owner, 21 Dec, on a card that read 93% and expanded to a single "industry 100%" line): these parts are
 * computed over the same row the number is computed over, with no paid-input strip. Until now this function stripped
 * description, skills and salary for a Free reader while sharedRawScore had stopped stripping (owner, 15 Dec: the
 * paywall is the skills list, not the arithmetic). So a Free card's number counted a skills part that its explanation
 * was computed without: the card could print a number built from four parts and expand to the one that survived the
 * strip, which is a number and an explanation that do not come from the same computation. The strip was not what
 * protected the paywall either - a part is a whole % of its own maximum and the skills LIST is a separate field
 * (`skills: isPro ? jobRow.skills : []` in the route), so a percentage never names the skills that were compared.
 * `includePaidInputs` stays in the signature because every caller passes it positionally; like the same parameter on
 * sharedRawScore it no longer changes the input.
 */
/**
 * The ordering key and the stated-factor count in one pass (27 Dec 2026).
 *
 * `sharedRawScore` and `sharedDisplayBreakdown` each score the row, so a caller that needs both - the feed's page order
 * needs the number to sort by and the count to break a tie - would pay for two scoring passes on every row of the page.
 * This returns the same pair from one call, through the same functions the two surfaces use, so nothing can drift.
 */
export function sharedScoreAndStatedFactors(
  row: any,
  answers: OnboardingAnswers | null,
  _includePaidInputs = true,
  now: number = Date.now(),
  shadow?: { shadow: ScoreShadow; index: number },
): { score: number | null; statedFactors: number | null } {
  if (!answers) return { score: null, statedFactors: null };
  if (!hasResumeSignals(answers.resumeProfile)) return { score: null, statedFactors: null };
  const scored = scoreJobRecommendation(row, answers, now, shadow ? { shadow: shadow.shadow, shadowIndex: shadow.index } : undefined);
  return { score: scored.score, statedFactors: statedFactorCount(creditedParts(scored.breakdown)) };
}

/** The parts a breakdown did not state, in the shape shareKeys.statedFactorCount reads. */
function creditedParts(b: { stated: Record<"skills" | "experience" | "seniority" | "industry", boolean> }): Partial<Record<"skills" | "experience" | "seniority" | "industry", true>> {
  const out: Partial<Record<"skills" | "experience" | "seniority" | "industry", true>> = {};
  for (const key of ["skills", "experience", "seniority", "industry"] as const) if (!b.stated[key]) out[key] = true;
  return out;
}

export function sharedDisplayBreakdown(row: any, answers: OnboardingAnswers | null, _includePaidInputs = true, now: number = Date.now()): MatchBreakdown | null {
  if (!answers) return null;
  // No resume, no number, so no breakdown either: four "not stated" tiles under nothing is a worse answer than the
  // add-a-resume state the card and detail already have.
  if (!hasResumeSignals(answers.resumeProfile)) return null;
  const scored = scoreJobRecommendation(row, answers, now);
  const b = scored.breakdown;
  const pct = (part: number | undefined, max: number) => Math.max(0, Math.min(100, Math.round(((part ?? 0) / max) * 100)));
  // The shares, as whole numbers that add up to the printed number (owner, 21 Dec, option (a)). The scorer records them
  // beside the breakdown, so the bars and the number are one arithmetic: the largest remainders take the rounding, which
  // is what keeps the sum equal to the headline instead of a point off it.
  // The bars show what was MEASURED; the number shows the floor when the floor is doing the work (owner, 21 Dec,
  // option (a) with a stated floor). So a row whose parts add up to 16 prints 35 marked as a minimum, and the reader can
  // still get from the parts to the measurement - the defect the owner reported was a number with no route to it.
  const measured = scored.score > 0 ? Math.round(scored.score) : 0;
  const floorApplied = displaySumScore(scored.score) > measured;
  const shares = wholeShares(partSharesFor(b), measured);
  const credited: Partial<Record<"skills" | "experience" | "seniority" | "industry", true>> = {};
  if (!b.stated.skills) credited.skills = true;
  if (!b.stated.experience) credited.experience = true;
  if (!b.stated.seniority) credited.seniority = true;
  if (!b.stated.industry) credited.industry = true;
  return {
    statedFactors: statedFactorCount(credited),
    skills: b.stated.skills ? pct(b.skillsScore, BREAKDOWN_MAX.skills) : null,
    experience: b.stated.experience ? pct(b.experienceScore, BREAKDOWN_MAX.experience) : null,
    seniority: b.stated.seniority ? pct(b.seniorityScore, BREAKDOWN_MAX.seniority) : null,
    industry: b.stated.industry ? pct(b.industryScore, BREAKDOWN_MAX.industry) : null,
    recency: pct(b.recencyScore, BREAKDOWN_MAX.recency),
    shares,
    ...(Object.keys(credited).length > 0 ? { credited } : {}),
    ...(floorApplied ? { floorApplied: true } : {}),
    ...(Object.keys(unstatedSidesFor(b)).length > 0 ? { unstated: unstatedSidesFor(b) } : {}),
  };
}
