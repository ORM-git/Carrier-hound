/**
 * What the filter bar may claim the server applied (30 Dec 2026).
 *
 * The feed's ladder relaxes one filter at a time to avoid an empty page, and the response says which ones it gave way
 * on (`x-cm-relaxed`). Nothing on the client read it, so a relaxed page kept showing the reader's filter as if it had
 * been applied: measured on a signed-in Pro account, `yearsBands=8+` answered `x-cm-relaxed: slow_search` with two rows
 * at "3+ yrs", and the bar showed "8+" over them.
 *
 * Two rules, and the second is what keeps this from becoming a new bug:
 *
 * 1. Only a relaxation this map knows clears a field. A token nobody has mapped clears nothing, because a bar that
 *    hides a filter the server DID apply is worse than the bug this fixes.
 * 2. No relaxations at all - absent header, a restore from cache, a healthy answer - returns null, and the caller keeps
 *    showing the reader's own filters. "We do not know" must never render as "fewer filters".
 */
import type { JobFilterValues } from "@/components/jobs/JobFilterBar";

/** The ladder's relaxation names, mapped to the filter fields each one makes untrue. */
const RELAXATION_FIELDS: Record<string, ReadonlyArray<keyof JobFilterValues>> = {
  place: ["location", "countryCode"],
  other_countries: ["countryCode"],
  salary: ["salaryMin"],
  seniority: ["level"],
  work_model: ["workModel"],
  date: ["datePosted"],
  job_type: ["jobType"],
  experience: ["experience", "requiredYears"],
  role: ["category"],
  category: ["category"],
  job_function: ["jobFunctionCategory", "jobFunctionSection", "jobFunctionPill"],
};

/** The reader's filters minus the ones the server said it did not apply, or null when nothing was relaxed. */
export function appliedFiltersFor(
  filters: JobFilterValues,
  relaxed: readonly string[] | null | undefined,
): JobFilterValues | null {
  if (!relaxed || relaxed.length === 0) return null;
  const next: JobFilterValues = { ...filters };
  let cleared = false;
  for (const token of relaxed) {
    const fields = RELAXATION_FIELDS[String(token).trim().toLowerCase()];
    if (!fields) continue;
    for (const field of fields) {
      if (next[field] === undefined || next[field] === "" || next[field] === null) continue;
      // A field the bar would render as a chip is the only one worth clearing; clearing an already-empty one would
      // claim a change that did not happen.
      (next as Record<string, unknown>)[field] = Array.isArray(next[field]) ? [] : "";
      cleared = true;
    }
  }
  return cleared ? next : null;
}
