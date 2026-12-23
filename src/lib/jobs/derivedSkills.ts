/**
 * Which skills the fit score compares against, and the switch that decides it.
 *
 * 23 Dec 2026. `jobs.derived_skills` is populated from the posting text by the per-section vocabulary
 * (`src/lib/resume/skillVocabulary.ts`) and version-stamped per row. It exists because `jobs.skills` - what the feed
 * writes at ingest - is empty on 93.1% of active rows and below the three that `SKILLS_EVIDENCE_MIN` needs on 98.8%,
 * so the skills part of the score does not exist on almost every listing.
 *
 * The rule, decided before the flag existed: the feed's skills win whenever they are enough to measure, and derived
 * skills are the fallback. Never merged - the feed owns its column, and a derivation must not be able to pass itself off
 * as the feed's data.
 *
 * Flag `DERIVED_SKILLS_IN_SCORE`, strict_true and default OFF. Off, this returns the job's own skills and the score is
 * exactly what it was. On, a row whose feed skills are too few is measured against its derived set instead of being
 * credited at half the measured mix for silence - which lowers a reader's number on sections they have no skills for.
 * That is the intended behaviour, not a defect.
 */
import { isFlagEnabled } from "@/lib/flags/flags";

export const DERIVED_SKILLS_FLAG = "DERIVED_SKILLS_IN_SCORE";

export function derivedSkillsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isFlagEnabled(DERIVED_SKILLS_FLAG, env);
}

/** The skills the score should compare against for one job row. */
export function scoringSkills(job: any, minSkills: number, enabled: boolean): string[] {
  let feed: string[] = [];
  try {
    feed = Array.isArray(job?.skills)
      ? job.skills.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    feed = [];
  }
  if (feed.length >= minSkills) return feed;
  if (!enabled) return feed;
  try {
    const derived = Array.isArray(job?.derived_skills)
      ? job.derived_skills.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    return derived.length >= minSkills ? derived : feed;
  } catch {
    return feed;
  }
}
