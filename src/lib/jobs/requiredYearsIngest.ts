/**
 * The required-years columns the FEED reads, derived from a job's own body at ingest.
 *
 * Why this file exists (25 Dec 2026): the years-band filter and the card's experience chip read
 * `jobs.min_experience_years` / `jobs.max_experience_years` (`src/lib/jobs/yearsBands.ts:42`, `jobFacts.ts:106-111`),
 * and the only writer of those two columns was the Python pipeline, which covers about 105 seed sources out of the
 * 22,907-source config. The TypeScript ingest has had a full extractor since checklist #16, but it writes a different
 * pair - `experience_years_min` / `experience_years_max` (`seniorityExperience.ts:244-253`) - which nothing in the API
 * reads, and it is gated behind a probe on `jobs.seniority_level`, a column no migration in this repository creates.
 * So the pipeline that walks the whole corpus wrote nothing the filter could see.
 *
 * This module is the write half only: the extractor is `parseYearsOfExperience`, the same one the API, the Python
 * pipeline and the backfill all use, contract-tested against `src/lib/jobs/__tests__/fixtures/required-years-cases.json`.
 *
 * Two rules, both about not damaging what is already there:
 *  - Nothing is written when the body states no requirement. The result is an EMPTY object, not a pair of nulls, so a
 *    row's existing value survives an upsert that did not re-derive it. A wrong band is worse than an empty one.
 *  - Provenance is written with the value: `experience_years_source = "description"`. The Python pipeline writes "ats"
 *    for bounds an ATS supplied; this function never claims that, and the backfill refuses to touch a row whose source
 *    is anything but this one.
 */
import { parseYearsOfExperience, REQUIRED_YEARS_SOURCE_DESCRIPTION } from "./requiredYears";

export interface RequiredYearsIngestColumns {
  min_experience_years?: number | null;
  max_experience_years?: number | null;
  experience_years_source?: string;
}

/**
 * Columns to merge into a job row, or `{}` when the body states no requirement.
 *
 * `min` set with `max` null is "N+"; `max` set with `min` null is "up to N"; both null cannot occur because the
 * extractor returns null rather than an empty pair.
 */
export function requiredYearsIngestColumns(
  job: { description?: string | null } | null | undefined,
  opts?: { existingSource?: string | null }
): RequiredYearsIngestColumns {
  // Precedence, and it is the Python engine's rule rather than a new one: a bound whose source is anything other
  // than "description" was not derived from this body (an ATS supplied it), so a description-derived value must not
  // replace it. Two writers disagreeing about which value wins is how a number becomes quietly wrong and nobody can
  // tell later; `keep_existing_years` in scripts/scraper/engine.py is the same rule on the other side.
  const existing = (opts?.existingSource ?? '').trim();
  if (existing && existing !== REQUIRED_YEARS_SOURCE_DESCRIPTION) return {};
  const bounds = parseYearsOfExperience(job?.description ?? null);
  if (!bounds) return {};
  if (bounds.min_experience_years === null && bounds.max_experience_years === null) return {};
  return {
    min_experience_years: bounds.min_experience_years,
    max_experience_years: bounds.max_experience_years,
    experience_years_source: REQUIRED_YEARS_SOURCE_DESCRIPTION,
  };
}
