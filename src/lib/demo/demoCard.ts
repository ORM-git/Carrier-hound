/**
 * The one demo card builder.
 *
 * Moved out of the read route on 16 Dec 2026, when the guest demo became public and had to be served from a stored
 * sample rather than the corpus. Two builders - one for the live rows, one for the sample - would drift, and the way
 * they drift is silent: a field that stops being filled, a logo that stops resolving. So the sample is built with this
 * function too, and the read route serves what was stored.
 *
 * Nothing here may read the database. It takes a row and returns the card the client reads.
 */

import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { displayCountry } from "@/lib/countries";
import { formatJobType } from "@/lib/jobs/formatJobType";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { formatSalaryUnlessUnknown } from "@/lib/salary/parser";

function companyLogoOf(row: any): string | null {
  const logo = row?.companies?.logo_url;
  return typeof logo === "string" && logo.trim() ? logo.trim() : null;
}

function companyDomainOf(row: any): string | null {
  const domain = row?.companies?.domain;
  return typeof domain === "string" && domain.trim() ? domain.trim() : null;
}

export function toDemoCard(row: any) {
  const companyLogo = companyLogoOf(row);
  return {
    id: row.id,
    title: row.title ?? "",
    company: row.company ?? "",
    company_id: row.company_id ?? null,
    companyId: row.company_id ?? null,
    location: row.location ?? "",
    salary:
      formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency || "USD", row.salary_period) ||
      row.salary_text ||
      "",
    date: formatPostedDate(row.posted_at),
    postedAt: row.posted_at ?? undefined,
    firstSeenAt: row.first_seen_at ?? null,
    remote: Boolean(row.remote ?? row.is_remote),
    is_remote: Boolean(row.is_remote ?? row.remote),
    remoteScope: row.remote_scope ?? undefined,
    remoteEligibility: row.remote_eligibility ?? undefined,
    country: displayCountry(row.country_code, row.country),
    type: formatJobType(row.job_type) ?? "",
    category: row.category ?? "",
    role_category: row.role_category ?? null,
    top_keywords: row.top_keywords ?? [],
    applyUrl: row.apply_url ?? "",
    applyDestination: classifyApplyDestination(row.apply_url),
    // Owner, 15 Dec: a letter tile on a recognisable employer is what he called scammy. The hosted mark lives on the
    // company (companies.logo_url), and jobs.logo_url is null on almost every row - 17,306 of 687,426 active jobs
    // carry one, while 435,224 carry a company mark - so a card built from the job column alone drew tiles for
    // employers whose mark we already hold. The job column stays the fallback, exactly as the card's own chain has it.
    logo: row.logo_url ?? companyLogo,
    logoUrl: row.logo_url ?? companyLogo,
    companyLogoUrl: companyLogo,
    companyDomain: companyDomainOf(row),
    comp_masked: false,
  };
}
