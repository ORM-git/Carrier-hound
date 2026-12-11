/**
 * Display-only hide policy (checklist #44, owner-settled 26 Nov): a job with no proper employer logo is not
 * shown in the jobs list. Rows are never deleted or modified; this only filters what the list renders.
 *
 * "Proper" here means a logo source exists for the employer: a stored (resolver-validated) logo URL on the
 * company or job, or a stored company domain. A job with neither can only ever render a letter tile.
 * A logo that fails to load is detected at render time: CompanyLogo reports when every candidate image has failed
 * (onUnresolved) and the page then hides that job too. Invisible-on-tile (white) logos are not detected client-side.
 *
 * Applies only where the employer is shown (Pro). Free/guest rows are masked and carry no logo or domain,
 * so the policy cannot and must not be applied to them. Saved/applied/hidden views are the user's own
 * records and are never thinned.
 */
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

type LogoFields = { logoUrl?: string | null; companyLogoUrl?: string | null; companyDomain?: string | null };
type EmployerFields = { company?: string | null };

const usableUrl = (u?: string | null) => {
  const v = (u || "").trim();
  return v.startsWith("https://") || v.startsWith("http://") || v.startsWith("/");
};

export function hasEmployerLogoSource(job: LogoFields): boolean {
  return usableUrl(job.companyLogoUrl) || usableUrl(job.logoUrl) || Boolean((job.companyDomain || "").trim());
}

/** True only when the employer itself was fetched. The masked placeholder is not an employer. */
export function employerIsKnown(job: EmployerFields): boolean {
  const name = (job.company || "").trim();
  return name.length > 0 && name !== MASKED_COMPANY_PLACEHOLDER;
}

/**
 * What a row can actually tell us about its employer's logo. Three answers, not two.
 *
 * "No logo source on this row" and "we never fetched a logo for this row" look identical to a two-valued
 * check, and that is how the Pro feed emptied itself: the browser's own jobs_public pool carries no logo
 * column at all and masks the employer as the placeholder, the unlock fills both in afterwards, and the
 * policy read the gap as "this employer has no logo" and withheld every card on the feed. Absence of
 * evidence is not evidence of absence, so the question is asked with a third answer.
 */
export type LogoEvidence = "present" | "absent" | "unknown";

export function logoEvidence(job: LogoFields & EmployerFields): LogoEvidence {
  if (hasEmployerLogoSource(job)) return "present";
  // No usable logo source. If the employer is visible too, that is a real answer: this employer has no logo.
  // If the employer is still masked, nothing about its logo has been fetched yet, so we have no answer.
  return employerIsKnown(job) ? "absent" : "unknown";
}

export function shouldApplyLogoHidePolicy(args: { isPro: boolean; activeTab: string; viewingHidden: boolean }): boolean {
  if (!args.isPro || args.viewingHidden) return false;
  return !["saved", "liked", "applied"].includes(args.activeTab);
}

type PolicyArgs = {
  isPro: boolean;
  activeTab: string;
  viewingHidden: boolean;
  unresolvedIds?: ReadonlySet<string>;
  /**
   * Ids the list has already put on screen. A card that has rendered is never removed by this policy, whatever
   * arrives afterwards: the unlock that fills the employer in can turn "unknown" into "absent", and blanking a
   * card the reader is looking at is the thing #44 was narrowed to prevent.
   */
  keepIds?: ReadonlySet<string>;
};

/**
 * Jobs the policy hides: an employer that was fetched and has no logo source at all, or a logo that failed to
 * load (every candidate image failed, reported by CompanyLogo through onUnresolved and held in unresolvedIds).
 * A row whose logo was never fetched is not hidden.
 */
export function isLogoHidden<T extends LogoFields & EmployerFields & { id: string }>(job: T, args: PolicyArgs): boolean {
  const evidence = logoEvidence(job);
  // A logo that was tried and failed is a confirmed answer, but only for a row that had a candidate to try.
  // CompanyLogo reports "unresolved" for a row with nothing to show as well (no candidate supplied, or every one
  // failed), so an unqualified read of that report repeats the same mistake one level down: a masked row has no
  // candidate because its logo was never fetched, and that is not a failure.
  if (evidence === "present" && args.unresolvedIds?.has(job.id)) return true;
  if (evidence !== "absent") return false;
  return !args.keepIds?.has(job.id);
}

export function applyLogoHidePolicy<T extends LogoFields & EmployerFields & { id: string }>(jobs: T[], args: PolicyArgs): T[] {
  return shouldApplyLogoHidePolicy(args) ? jobs.filter((j) => !isLogoHidden(j, args)) : jobs;
}

/**
 * Count shown in the first-visit welcome ("We found N roles"). The server total counts jobs this policy may
 * hide, and the hidden share of unloaded pages is unknown, so once anything has been hidden no number is
 * claimed (null = generic copy) rather than an overstated or guessed one.
 */
export function welcomeRecommendedCount(args: { isDegraded: boolean; logoHidAny: boolean; totalCount: number | null; loaded: number; totalCountScope?: "matched" | "unfiltered_estimate" }): number | null {
  // Unknown total (country filter applied server-side, or a degraded answer that reported none): the loaded
  // subset is not a total, so claim no number at all.
  if (args.isDegraded || args.logoHidAny || args.totalCountScope === "unfiltered_estimate" || args.totalCount === null) return null;
  return Math.min(args.totalCount || args.loaded, 30);
}
