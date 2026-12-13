/**
 * src/lib/ingest/rowSkills.ts
 *
 * The one decision about a job row's `skills` column at write time, kept out of scripts/ingest.ts
 * so it can be tested without a database.
 *
 * Two rules, in order:
 *  1. Skills an adapter already provides are kept exactly as sent. They are the source's own data.
 *  2. Otherwise the row's own title and description are matched against SKILLS_TAXONOMY (the same
 *     list the resume parser uses), deterministically, with no model call.
 *
 * A row with no description text lands an empty array, never a guess. At write time the adapter's
 * description is in memory in the same loop that builds the row (it is the same string that gets
 * offloaded to job_descriptions), so this reads no table.
 */

import { extractJobSkills } from "@/lib/jobs/skillExtraction";

export interface IngestSkillSource {
  title?: string | null;
  description?: string | null;
  skills?: unknown;
}

/** Adapter skills if any, else deterministic extraction from title + description. */
export function rowSkillsForIngest(job: IngestSkillSource): string[] {
  const provided = Array.isArray(job.skills)
    ? job.skills.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : [];
  if (provided.length > 0) return provided;
  return extractJobSkills({ title: job.title, description: job.description }).skills;
}
