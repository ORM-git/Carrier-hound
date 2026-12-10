/**
 * The currency a job row is allowed to claim.
 *
 * A source that states no amount states no currency either. Defaulting to USD
 * on such a row asserts a currency nobody named, and the jobs.currency column
 * default ('USD') does the same whenever the writer omits the column. Only an
 * amount, or a currency the source itself stated, justifies a value here.
 */
export interface CurrencyClaimInput {
  currency?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_text?: string | null;
}

export function resolveCurrency(job: CurrencyClaimInput): string | null {
  if (job.currency) return job.currency;
  const hasAmount =
    job.salary_min != null ||
    job.salary_max != null ||
    Boolean(job.salary_text && job.salary_text.trim());
  return hasAmount ? 'USD' : null;
}
