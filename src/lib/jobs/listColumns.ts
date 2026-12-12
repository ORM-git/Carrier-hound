/**
 * Columns the jobs list query selects for a non-Pro viewer (guest, or a signed-in Free user).
 *
 * One list, so the guest and Free paths cannot drift apart, and every column here is read by the
 * list mapper, the card, or the client-side filters. A column nothing reads makes every row wider
 * and every heap page in the page fetch costlier, which is what makes a sparse filter shape time out,
 * so unused columns are deliberately left out rather than kept "just in case".
 *
 * Guest and Free differ in exactly one way: the five salary columns. Without a userId the response
 * carries `salary: ""` and `salary_display`/`salary_original: null`, so the amounts are never read;
 * a signed-in Free row still gets them. Nothing else reads salary_min/max/currency/period/salary_text
 * on the non-Pro path, because the Free match score and its revision use the non-paid inputs only.
 *
 * Left out on purpose:
 *   - top_keywords: stored keywords are derived from the locked description, so the non-Pro mapper
 *     ignores them and derives title-only keywords with extractTopKeywords instead.
 *   - source, source_type: only ever used in the WHERE clause (source-type filters), never mapped.
 *   - salary_*: see above.
 *
 * `company` stays even though a guest card always prints "Verified Employer": a multi-word query
 * re-ranks the returned window on the company name in app code, so dropping it would change order.
 */
export const NON_PRO_LIST_COLUMNS = [
  "id",
  "title",
  "company",
  "location",
  "category",
  "remote",
  "remote_scope",
  "remote_eligibility",
  "country_code",
  "country",
  "job_type",
  "verified",
  "posted_at",
  "created_at",
  "first_seen_at",
  "company_id",
  "role_category",
  "is_remote",
] as const;

export const NON_PRO_LIST_SALARY_COLUMNS = [
  "salary_min",
  "salary_max",
  "currency",
  "salary_period",
  "salary_text",
] as const;

/** The non-Pro select list. `withSalary` is true for a signed-in Free viewer, false for a guest. */
export function nonProListColumns(opts: { withSalary: boolean }): string {
  return [...NON_PRO_LIST_COLUMNS, ...(opts.withSalary ? NON_PRO_LIST_SALARY_COLUMNS : [])].join(", ");
}
