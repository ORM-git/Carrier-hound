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
  /**
   * The employer, when the caller knows it. Rule 3 rejects a skill whose only sentence names the employer
   * ("About Docker" on a Docker posting, "companies that Eye Security protects"), and it cannot do that without the
   * name. Optional so every existing caller still compiles; every ingest caller passes it (26 Dec 2026).
   */
  company?: string | null;
}

/** Adapter skills if any, else deterministic extraction from title + description. */
export function rowSkillsForIngest(job: IngestSkillSource): string[] {
  const provided = Array.isArray(job.skills)
    ? job.skills.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : [];
  if (provided.length > 0) return provided;
  // Title only, deliberately (13 Dec 2026). A sample of 50 rows written by the full extractor found about one in four
  // skills wrong, and every one came from body text: a company blurb ("we process every payment through our own
  // payroll partner" -> Payroll), a product description ("the Platform for AI Success" -> Machine Learning), or a
  // neighbouring function ("at the intersection of Product Management" -> Product Management). Until the body
  // classifier is fixed, this path writes what the title supports and leaves the rest null, because a wrong skill
  // makes the live skills filter exclude a job a reader should have seen.
  // The body is read again (26 Dec 2026). Title-only was the 13 Dec trade while the body extractor wrote about one
  // skill in four wrong; the gates above are what makes the body safe to read, and #3453's six-line change is this one.
  // The employer's name goes with it, because the employer-mention gate cannot fire on the ingest path without it.
  return extractJobSkills({ title: job.title, description: job.description, company: job.company }).skills;
}
