/**
 * The Pro feed's list select, written out instead of `*`.
 *
 * `*` asks PostgREST for every column of `jobs` plus the joined `companies` row, while the Pro payload reads a known
 * subset of them. On the same request shape that difference is the Pro reader's extra database time: the overnight loop
 * measured Pro at `db` 3.2-5.1s against Free at 0.9-1.5s at `pageSize=20`, and on filter-only shapes this select is the
 * only Pro-only database cost the query can reach (the description hydration at route.ts:1881 runs for Free readers
 * with a resume too, and the FTS predicate at :994 needs a search string).
 *
 * Every name below is here because a read on the Pro path consumes it, and the list was derived from the reads rather
 * than from the table:
 *
 * - the Pro branch of the response mapper (id, title, company, company_id, location, category, role_category,
 *   top_keywords, remote, is_remote, remote_scope, remote_eligibility, country, country_code, job_type, verified,
 *   posted_at, created_at, first_seen_at, salary_min, salary_max, currency, salary_period, salary_text, apply_url,
 *   logo_url, canonical_domain, description, skills, applicant_count, work_authorization_requirements);
 * - `leanProListFields` (title, description, skills, category) and the facts it derives (min/max_experience_years);
 * - the score and its breakdown (`scoreJobRecommendation`, `resumeSkillsPart`, `resumeSeniorityPart`,
 *   `resumeIndustryPart`): title, category, skills, salary_min, salary_max, salary_text, salary_period, currency,
 *   country_code, location, job_type, min/max_experience_years;
 * - `detectCompanyCategory` (company, canonical_domain, country_code) and the companies join
 *   (name, logo_url, category, industry, canonical_domain, domain). The mapper also reads `company_slug`, which is not a
 *   column of public.jobs (information_schema count 0, 17 Dec) - the read yields undefined and the detector falls back,
 *   so it is not selected. route.ts:934 records the old filter clause asking for it by mistake.
 *
 * One name the mapper reads is in the list because it is a live column and the payload depends on it:
 * `work_authorization_requirements` feeds `sponsorLikely` and is not null on 690,114 of 760,756 rows (681,419 active),
 * with 418 active rows stating sponsorship, so leaving it out would have reported sponsorLikely false for every one of
 * them. The repository evidence that first said it was only a proposed migration was wrong: it is applied.
 *
 * The safety net for everything else is in the route: a query that comes back with Postgres 42703 (a column this list
 * names but the table does not have) is retried once with `PRO_SELECT_STAR`, so a wrong name here costs one extra
 * query and a warning rather than a blank field or a broken feed for every Pro reader.
 */

/** Columns of `jobs` the Pro payload reads. */
export const PRO_JOB_COLUMNS = [
  "id",
  "title",
  "company",
  "company_id",
  "location",
  "category",
  "role_category",
  "top_keywords",
  "remote",
  "is_remote",
  "remote_scope",
  "remote_eligibility",
  "country",
  "country_code",
  "job_type",
  "verified",
  "posted_at",
  "created_at",
  "first_seen_at",
  "salary_min",
  "salary_max",
  "currency",
  "salary_period",
  "salary_text",
  "apply_url",
  "logo_url",
  "canonical_domain",
  "description",
  "skills",
  // The pair ingest fills (25 Dec 2026). min/max_experience_years are NULL on every active row, so a row selected with
  // them could not render the years chip.
  "experience_years_min",
  "experience_years_max",
  "applicant_count",
  "work_authorization_requirements",
] as const;

/** The joined company fields the Pro payload reads. Same six the `*` select's embed named. */
export const PRO_COMPANY_COLUMNS = [
  "name",
  "logo_url",
  "category",
  "industry",
  "canonical_domain",
  "domain",
] as const;

/** What the Pro query asks for: the named columns plus the same companies embed `*` carried. */
export const PRO_SELECT = `${PRO_JOB_COLUMNS.join(", ")}, companies(${PRO_COMPANY_COLUMNS.join(", ")})`;

/**
 * The select this replaced. Kept for the 42703 retry: if the named list names a column the table does not have, the
 * reader still gets their feed, and the warning says which column to remove.
 */
export const PRO_SELECT_STAR = `*, companies(${PRO_COMPANY_COLUMNS.join(", ")})`;

/**
 * Postgres "undefined_column" (42703), the only error a wrong name in {@link PRO_SELECT} can produce. PostgREST passes
 * the code through, and its message names the column, which is what the warning logs.
 */
export function isUndefinedColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  if (String(e.code ?? "") === "42703") return true;
  const message = typeof e.message === "string" ? e.message.toLowerCase() : "";
  return message.includes("42703") || (message.includes("column") && message.includes("does not exist"));
}
