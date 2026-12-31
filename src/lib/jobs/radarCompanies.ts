/**
 * jobs_public masks the employer as the placeholder "Verified Employer" (supabase/migrations/20261010_lock_paid_jobs_data.sql).
 * The placeholder is not a company and says nothing about verification, so Radar must not list it as a top company.
 */
export const MASKED_COMPANY_PLACEHOLDER = "Verified Employer";

export function radarCompanyName(company: unknown): string | null {
  if (typeof company !== "string") return null;
  const name = company.trim();
  return name && name !== MASKED_COMPANY_PLACEHOLDER ? name : null;
}

/**
 * The company as a reader sees it. A hidden employer is called hidden, with the words the card and the detail use: the
 * placeholder read as a verification that went away when the row became real (row 191).
 */
export function companyLabel(company: unknown): string {
  return radarCompanyName(company) ?? "Company hidden";
}
