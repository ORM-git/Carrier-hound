/**
 * Display-only hide policy (checklist #44, owner-settled 26 Nov): a job with no proper employer logo is not
 * shown in the jobs list. Rows are never deleted or modified; this only filters what the list renders.
 *
 * "Proper" here means a logo source exists for the employer: a stored (resolver-validated) logo URL on the
 * company or job, or a stored company domain. A job with neither can only ever render a letter tile.
 * A logo that fails to load is detected at render time (CompanyLogo reports when every candidate image has failed),
 * but that is a network failure, not a missing logo, so it never removes the row. Invisible-on-tile (white) logos
 * are not detected client-side.
 *
 * Applies only where the employer is shown (Pro). Free/guest rows are masked and carry no logo or domain,
 * so the policy cannot and must not be applied to them. Saved/applied/hidden views are the user's own
 * records and are never thinned.
 */
type LogoFields = { logoUrl?: string | null; companyLogoUrl?: string | null; companyDomain?: string | null };

const usableUrl = (u?: string | null) => {
  const v = (u || "").trim();
  return v.startsWith("https://") || v.startsWith("http://") || v.startsWith("/");
};

export function hasEmployerLogoSource(job: LogoFields): boolean {
  return usableUrl(job.companyLogoUrl) || usableUrl(job.logoUrl) || Boolean((job.companyDomain || "").trim());
}

export function shouldApplyLogoHidePolicy(args: { isPro: boolean; activeTab: string; viewingHidden: boolean }): boolean {
  if (!args.isPro || args.viewingHidden) return false;
  return !["saved", "liked", "applied"].includes(args.activeTab);
}

type PolicyArgs = {
  isPro: boolean;
  activeTab: string;
  viewingHidden: boolean;
  /** Load failures reported by CompanyLogo. Accepted for call-site compatibility and deliberately NOT a hide reason. */
  unresolvedIds?: ReadonlySet<string>;
};

/**
 * Jobs the policy hides: only those with no logo source at all.
 *
 * A logo that fails to LOAD is not a job without a logo. CompanyLogo reports a load failure through onUnresolved
 * and the page holds those ids in unresolvedIds, but that used to remove the row: on a slow connection the images
 * time out, every row on page one is withheld, the list hits zero, and the page then spends seconds silently
 * fetching more pages behind a loading label the reader cannot see past. Rows the server already returned are
 * never thrown away because an image failed; the card renders its letter tile instead.
 */
export function isLogoHidden<T extends LogoFields & { id: string }>(job: T): boolean {
  return !hasEmployerLogoSource(job);
}

export function applyLogoHidePolicy<T extends LogoFields & { id: string }>(jobs: T[], args: PolicyArgs): T[] {
  return shouldApplyLogoHidePolicy(args) ? jobs.filter((j) => !isLogoHidden(j)) : jobs;
}

/**
 * A hidden row that is waiting on its Pro data rather than being genuinely logo-less. "Verified Employer" is the
 * placeholder the masked mapper writes on a row that has not been through the Pro unlock, so such a row has no logo
 * source because the client has not been told the employer yet. Another page cannot resolve it, and spending a fetch
 * on one is what turned a single blank column into four full pool reads on the 11 Dec cold load.
 */
export function logoHideAwaitsProData<T extends LogoFields & { id: string } & { company?: string | null }>(
  jobs: T[],
  args: PolicyArgs,
): boolean {
  if (!shouldApplyLogoHidePolicy(args)) return false;
  return jobs.some((j) => isLogoHidden(j) && !hasEmployerLogoSource(j) && (j.company || "").trim() === "Verified Employer");
}

/**
 * Ordering, where hiding used to be (owner's decision, 11 Dec): a card whose logo failed to LOAD is not hidden and
 * not moved while the reader is looking at it - it sorts below the cards whose logo resolved, and only when a batch
 * is composed. The caller passes the unresolved set as it stood when the batch was composed, so a logo that times
 * out later changes nothing on screen until the next batch.
 *
 * Stable: rows keep their relative order inside each group, so this never reshuffles the feed's own ranking.
 */
export function sortUnresolvedLast<T extends { id: string }>(jobs: T[], unresolvedIds?: ReadonlySet<string>): T[] {
  if (!unresolvedIds || unresolvedIds.size === 0) return jobs;
  const resolved: T[] = [];
  const unresolved: T[] = [];
  for (const job of jobs) (unresolvedIds.has(job.id) ? unresolved : resolved).push(job);
  return unresolved.length === 0 ? jobs : [...resolved, ...unresolved];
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
