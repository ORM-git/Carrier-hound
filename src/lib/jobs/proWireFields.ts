import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { formatSalaryUnlessUnknown } from "@/lib/salary/parser";
import { sanitizeExternalUrl, stripHtmlAndExecutableMarkup } from "@/lib/security/xss";

/**
 * The feed's camelCase keys for one job row, in one place.
 *
 * Owner 10 Dec: /api/jobs/recommended and /api/jobs/pro must send one shape for one job, and the two copies
 * of these expressions drifted twice in a day. Every value here is the feed's own expression, copied verbatim:
 * salary prefers the row's salary_display and is stripped of markup, date and postedAt keep first_seen_at in
 * the chain, and applyUrl goes through the same sanitizer the client applies before it reaches an href.
 *
 * Salary can legitimately differ between a pro response and a feed row for one viewer: the pro route passes
 * the viewer's preferred-currency display string as `displaySalary`, and the feed does no currency conversion
 * at all. That is a feature of the detail unlock, not drift, so do not "fix" it by deleting the conversion.
 */
export function proWireFields(
  row: any,
  ctx: { displaySalary?: string | null; isInactive?: boolean }
) {
  const inactive = Boolean(ctx.isInactive);
  return {
    date: formatPostedDate(row?.posted_at || row?.first_seen_at || row?.created_at),
    postedAt: row?.posted_at || row?.first_seen_at || row?.created_at || null,
    firstSeenAt: row?.first_seen_at ?? null,
    salary: stripHtmlAndExecutableMarkup(
      row?.salary_display || ctx.displaySalary || formatSalaryUnlessUnknown(row?.salary_min, row?.salary_max, row?.currency, row?.salary_period) || row?.salary_text || ""
    ),
    applyUrl: inactive ? "" : (sanitizeExternalUrl(row?.apply_url) || ""),
    remoteScope: row?.remote_scope || undefined,
    remoteEligibility: row?.remote_eligibility || undefined,
    type: wireJobType(row?.job_type),
    remote: Boolean(row?.remote),
    logoUrl: row?.logo_url || row?.logoUrl || row?.companies?.logo_url || null,
    companyLogoUrl: row?.companies?.logo_url || null,
    companyDomain: row?.companies?.domain || null,
    companyId: row?.company_id || row?.companyId || row?.companyProfile?.companyId || null,
  };
}
