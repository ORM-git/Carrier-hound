/**
 * jobs_public masks the employer as the placeholder "Verified Employer" (supabase/migrations/20261010_lock_paid_jobs_data.sql).
 * The placeholder is not a company and says nothing about verification, so Radar must not list it as a top company.
 */
export const MASKED_COMPANY_PLACEHOLDER = "Verified Employer";

import { isUnnamedEmployerName } from "@/lib/companies/unnamedEmployer";

/**
 * The name Radar may list as a top company, or null.
 *
 * Radar builds these lists from the jobs text and never reads the companies table, so a flag on a company row
 * cannot reach here: "Emp 1" sat at the top of finance while every company-table check in the app was irrelevant to
 * this surface. The name rule is the only thing that can stop it, and it is imported rather than copied so the
 * radar, the ingest and the rest of the app cannot disagree about what an employer name is.
 */
export function radarCompanyName(company: unknown): string | null {
  if (typeof company !== "string") return null;
  const name = company.trim();
  if (!name || name === MASKED_COMPANY_PLACEHOLDER) return null;
  return isUnnamedEmployerName(name) ? null : name;
}
