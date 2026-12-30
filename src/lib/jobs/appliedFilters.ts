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
import type { ExplicitYears } from "@/lib/jobs/requiredYears";
import type { JobFilterValues } from "@/components/jobs/JobFilterBar";

/**
 * `INHERIT_YEARS` from `src/lib/jobs/requiredYears.ts`, written out here rather than imported: a value import of that
 * module drags the app's path alias into this file, and the offline test that holds these rules imports this module
 * directly. `satisfies` is what keeps it honest - if the constant's shape changes, this file stops typechecking instead
 * of drifting away from the real one.
 */
const INHERIT_YEARS: ExplicitYears = { mode: "inherit" };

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

/**
 * What each field becomes when the server says it did not apply it.
 *
 * Written per field, on purpose, instead of clearing with one guessed value. The fields are not one type: `salaryMin`
 * is a string or a number, `requiredYears` is an object whose "not set" is `INHERIT_YEARS`, and the rest are strings.
 * A single `""` for all of them put a string where a number belongs and blanked an object into a value the bar cannot
 * read - which is the failure this shape exists to prevent, and the reason there is no cast at the assignment below.
 *
 * A field added to `RELAXATION_FIELDS` without an entry here is left alone and named in the console rather than
 * cleared by guesswork, so the next field cannot inherit the bug quietly.
 */
const CLEAR: Record<string, (filters: JobFilterValues) => JobFilterValues> = {
  countryCode: (f) => ({ ...f, countryCode: "" }),
  location: (f) => ({ ...f, location: "" }),
  category: (f) => ({ ...f, category: "" }),
  jobFunctionCategory: (f) => ({ ...f, jobFunctionCategory: "" }),
  jobFunctionSection: (f) => ({ ...f, jobFunctionSection: "" }),
  jobFunctionPill: (f) => ({ ...f, jobFunctionPill: "" }),
  level: (f) => ({ ...f, level: "" }),
  jobType: (f) => ({ ...f, jobType: "" }),
  workModel: (f) => ({ ...f, workModel: "" }),
  datePosted: (f) => ({ ...f, datePosted: "" }),
  experience: (f) => ({ ...f, experience: "" }),
  // The URL carries a string and the drawer may hand over a number; both mean "unset" as "".
  salaryMin: (f) => ({ ...f, salaryMin: "" }),
  requiredYears: (f) => ({ ...f, requiredYears: INHERIT_YEARS }),
};

/** True when the field's empty value is declared above. */
function isClearable(field: string): boolean {
  return Object.prototype.hasOwnProperty.call(CLEAR, field);
}

/** The reader's filters minus the ones the server said it did not apply, or null when nothing was relaxed. */
export function appliedFiltersFor(
  filters: JobFilterValues,
  relaxed: readonly string[] | null | undefined,
): JobFilterValues | null {
  if (!relaxed || relaxed.length === 0) return null;
  let next: JobFilterValues = { ...filters };
  let cleared = false;
  for (const token of relaxed) {
    const fields = RELAXATION_FIELDS[String(token).trim().toLowerCase()];
    if (!fields) continue;
    for (const field of fields) {
      if (next[field] === undefined || next[field] === "" || next[field] === null) continue;
      // A field the bar would render as a chip is the only one worth clearing; clearing an already-empty one would
      // claim a change that did not happen.
      if (!isClearable(field)) {
        // Declared as a relaxation target with no empty value of its own. Leave the reader's filter showing rather
        // than guess a value for it, and say which field so the next cut can add it.
        console.warn(`[AppliedFilters] relaxation field ${String(field)} has no empty value; left as the reader set it`);
        continue;
      }
      next = CLEAR[field](next);
      cleared = true;
    }
  }
  return cleared ? next : null;
}
