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
  "salary_min, salary_max, salary_period, currency, first_seen_at, posted_at, created_at, category, country, country_code, " +
  // The years pair ingest fills (25 Dec 2026). NOT min/max_experience_years: those are NULL on every active row, so
  // selecting them costs transfer and answers nothing. The band filter and the card's years chip both read this pair.
  "experience_years_min, experience_years_max, " +
  // The Level facet's column arm (26 Dec 2026): the client mirror classifies from this value, so the row has to carry
  // it or the drawer and the feed disagree about which level a row belongs to.
  "seniority_level";

const PUBLIC_COLUMNS =
  "id, title, location, remote, remote_scope, remote_eligibility, job_type, first_seen_at, last_seen_at, posted_at, " +
  "created_at, status, is_active, category, country, country_code, " +
  // The years pair, on the NO-service-key read too (25 Dec 2026, live). #3607 added it to service.ts's
  // PUBLIC_SELECT_COLUMNS, which is the search route's Free read - not this one. This constant is what
  // /api/jobs/recommended's Free pool selects with, so the Free card's years chip had no data at all: measured on
  // build 6f00a4629622, 70 cards, 70 chips, every one "0+ years". Two constants, one fixed, is how a fix lands on the
  // path nobody's request takes.
  "experience_years_min, experience_years_max, " +
  // The Level facet's column arm on the NO-service-key read too (26 Dec 2026). The client mirror classifies from this
  // value, and a deployment without the service key reads public.jobs_public, which now carries the column
  // (20261226b_jobs_public_seniority_level.sql). Without it here the Free pool's rows would carry no level at all and
  // the drawer would disagree with the server clause about the same row.
  "seniority_level";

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
    // `jobFunctionActive` stays on PoolSelectOptions so every caller is unchanged, but nothing reads it here any more:
    // both taxonomy columns ride on every service-key read, because the card's label needs them on a plain load too.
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
  // Both taxonomy columns, on EVERY service-key read (24 Dec 2026). `job_function_category` used to ride only when a
  // pick was active, written for a world where the card did not read it. It reads it now: the label chain is
  // section -> category -> nothing, and the category is the coarser half of the coverage.
  //
  // These are TAXONOMY values, not the legacy `job.category`. Both columns exist and they are different vocabularies;
  // the card must never pick up the legacy one, which is the bug this replaced.
  //
  // Measured sizes (SQL lane, 24 Dec): 8-35 bytes, largest 35, inline, not TOASTed. Section covers 54.4% of active
  // rows and the category lifts the labelled share to 66.8%; the rest is genuinely unclassified and prints nothing.
  if (hasServiceKey && !columns.includes("job_function_category")) {
    columns += ", job_function_category";
  }
  // The card's label, on EVERY service-key read rather than only a filtered one (24 Dec 2026).
  //
  // The card printed `job.category`, the legacy 23-value column, so a regulatory affairs role in a Healthcare feed
  // carried a pill reading "QA Testing". The taxonomy's own section is the honest label, and it has to ride on the
  // row unconditionally: a reader on a plain, unfiltered load is looking at cards too, and that is the load the
  // wrong label was photographed on.
  //
  // `job_function_section` is a text column on `jobs` (migration 20261220a:35). There is NO `job_function_pill`
  // column - the pill lives in `public.job_function_pill_map`, a per-title lookup table - so the row carries the
  // section only, and a row with no section prints no label rather than a guessed one.
  if (hasServiceKey && !columns.includes("job_function_section")) {
    columns += ", job_function_section";
  }
  return columns;
}

/** The base columns, split - the shape a test asserts against. */
export const POOL_BASE_COLUMNS: string[] = BASE_COLUMNS.split(",").map((c) => c.trim());
