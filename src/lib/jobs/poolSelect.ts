/**
 * The column list the recommended pool selects.
 *
 * Measured 20 Dec on live main: the pool read moves 500 rows and 321,411 characters of JSON in ~1,600 ms, while the
 * same query executes in 44-115 ms. The pool phase is the transfer, so a column nothing reads is paid for on every
 * request that misses the pool cache. The list below is therefore "what ranking, capping and the card read", not a
 * general row shape - and it is kept in a module rather than inline in the route so that list and the scoring path can
 * be checked against each other. `poolSelectCoversScoring.test.ts` records every row field the ranking path reads and
 * fails if one of them is not selected here.
 *
 * What a trim can and cannot take: all twenty base columns are read by the ranking path (see the test's recorded set),
 * so the list is already the scoring list. The only columns that could go are ones whose removal changes a score or a
 * card field, which is a decision, not a cleanup.
 */
export type PoolSelectOptions = {
  /** False on the public table (no service key): it has no description, skills or company columns. */
  hasServiceKey: boolean;
  /** A resume is what makes the score read the posting's text. */
  hasResume: boolean;
  /** The ingest-time scoring_inputs jsonb instead of the description text (RECOMMENDED_LEAN_SCORING_INPUTS). */
  leanScoringInputsOn: boolean;
  isPro: boolean;
  /** Pro preferred-skills matching reads the skills column even without a resume. */
  hasPreferredSkills: boolean;
  /** An active skill exclusion filters the pool in memory, so the pool has to carry the list it filters on. */
  needsSkillsForExclusion: boolean;
  /**
   * A job-function category or section pick is active, so the pool carries the taxonomy the filter selects on and the
   * card can print it instead of the old `category` classifier (main, 24 Dec). Only the `jobs` table has the column, so
   * this is inert without the service key - which is also the only shape a pick is servable in.
   */
  jobFunctionActive?: boolean;
};

const BASE_COLUMNS =
  "id, title, company, company_id, location, remote, remote_scope, remote_eligibility, job_type, salary_text, " +
  "salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at, category, country, country_code";

const PUBLIC_COLUMNS =
  "id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at, last_seen_at, posted_at, " +
  "created_at, status, is_active, category, country, country_code";

/** The columns that ride in the pool only for the readers whose score reads them. */
export const CONDITIONAL_SCORING_COLUMNS = ["description", "skills", "scoring_inputs"] as const;

export function poolSelectColumns(options: PoolSelectOptions): string {
  const {
    hasServiceKey,
    hasResume,
    leanScoringInputsOn,
    isPro,
    hasPreferredSkills,
    needsSkillsForExclusion,
    jobFunctionActive,
  } = options;

  let columns = hasServiceKey ? BASE_COLUMNS : PUBLIC_COLUMNS;
  if (hasServiceKey) {
    if (hasResume) {
      // The derived inputs, not the text they were derived from, when ingest has filled them.
      columns += leanScoringInputsOn ? ", scoring_inputs, skills" : ", description, skills";
    } else if (isPro && hasPreferredSkills) {
      columns += ", skills";
    }
  }
  if (needsSkillsForExclusion && !columns.includes("skills")) {
    columns += ", skills";
  }
  // One column, and only for the reader who picked a category or section: the card prints it in place of `category`.
  if (jobFunctionActive && hasServiceKey && !columns.includes("job_function_category")) {
    columns += ", job_function_category";
  }
  return columns;
}

/** The base columns, split - the shape a test asserts against. */
export const POOL_BASE_COLUMNS: string[] = BASE_COLUMNS.split(",").map((c) => c.trim());
