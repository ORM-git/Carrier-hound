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
  // The description is read again, deliberately (24 Dec 2026).
  //
  // It was title-only from 13 Dec because the body extractor then wrote about one skill in four wrong, and every one
  // came from body text: a company blurb ("we process every payment through our own payroll partner" -> Payroll), a
  // product description ("the Platform for AI Success" -> Machine Learning), or a neighbouring function ("at the
  // intersection of Product Management"). That trade - wrong skills for no skills - was right at the time and is why
  // most of the corpus carries no skills.
  //
  // The body classifier has since been tightened (boilerplate-page rule, ordinary-word rule, and a field gate on the
  // six names that carried the false tail), measured at 21.5% yield at 97% precision on 200 hand-read rows. Under
  // those rules the two failures above no longer reproduce: the blurb and the product description both yield
  // nothing from the body, while a real posting adds the stack it names ("React, TypeScript and AWS" -> all three).
  // The title-only path found React and missed TypeScript and AWS on that same row.
  return extractJobSkills({ title: job.title, description: job.description }).skills;
}
