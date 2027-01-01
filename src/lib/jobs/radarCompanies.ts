/**
 * A masked row is a row whose employer is withheld. Two strings stand for that state today:
 *
 * - MASKED_COMPANY_PLACEHOLDER, "Company hidden", is the label the routes emit and the one a reader sees.
 * - LEGACY_MASKED_COMPANY_LABEL, "Verified Employer", is what the jobs_public view still substitutes
 *   (supabase/migrations/20261203a_jobs_public_signed_in_salary.sql and the three that follow it; issue 4493 tracks
 *   retiring it). Radar reads company straight from the view, so until that migration lands the view hands Radar the
 *   old string.
 *
 * Both are the mask, and neither is a company. A reader of this module must ask isMaskedCompany, never compare one
 * string: filtering only the new label is how the old one would come back into the company lists Radar exists to keep
 * clean.
 */
export const MASKED_COMPANY_PLACEHOLDER = "Company hidden";

/** The label the view still substitutes for a withheld employer, retired by the migration issue 4493 tracks. */
export const LEGACY_MASKED_COMPANY_LABEL = "Verified Employer";

const MASKED_COMPANY_LABELS = new Set([MASKED_COMPANY_PLACEHOLDER, LEGACY_MASKED_COMPANY_LABEL]);

/** True when the value is a mask rather than a company name, whichever spelling it arrives in. */
export function isMaskedCompany(company: unknown): boolean {
  return typeof company === "string" && MASKED_COMPANY_LABELS.has(company.trim());
}

export function radarCompanyName(company: unknown): string | null {
  if (typeof company !== "string") return null;
  const name = company.trim();
  return name && !MASKED_COMPANY_LABELS.has(name) ? name : null;
}

/**
 * The company as a reader sees it. A hidden employer is called hidden, with the words the card and the detail use: the
 * placeholder read as a verification that went away when the row became real (row 191).
 */
export function companyLabel(company: unknown): string {
  return radarCompanyName(company) ?? MASKED_COMPANY_PLACEHOLDER;
}
