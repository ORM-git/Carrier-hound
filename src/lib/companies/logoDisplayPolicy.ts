/**
 * Employer logo presence, and the count shown in the first-visit welcome.
 *
 * History: checklist #44 (owner-settled 26 Nov) said a job with no proper employer logo is not shown in the
 * jobs list, and on 12 Dec the owner found the cost of it - a Hospitality filter answered with 75 matching jobs
 * rendered 4, because hotels have no stored logo or domain. Hiding a row was never the fix for an empty logo
 * space: CompanyLogo already draws a letter tile for that (W for Wise, A for Anthropic), so the card looks
 * complete without the employer's mark.
 *
 * Owner call, 12 Dec, relayed: the hide policy stops hiding rows anywhere. A job with no logo source renders the
 * letter block. A logo whose images all fail to load (a slow connection, a blocked host) is the same case and must
 * not change how many jobs exist, because a network condition is not a fact about the corpus.
 *
 * What remains here is the presence predicate, kept because the letter-tile path and the employer-resolution
 * reporting still ask whether an employer has a logo at all.
 */
type LogoFields = { logoUrl?: string | null; companyLogoUrl?: string | null; companyDomain?: string | null };

const usableUrl = (u?: string | null) => {
  const v = (u || "").trim();
  return v.startsWith("https://") || v.startsWith("http://") || v.startsWith("/");
};

export function hasEmployerLogoSource(job: LogoFields): boolean {
  return usableUrl(job.companyLogoUrl) || usableUrl(job.logoUrl) || Boolean((job.companyDomain || "").trim());
}

/**
 * Count shown in the first-visit welcome ("We found N roles"). Nothing is hidden from the list any more, so the
 * only reason to withhold a number is an unknown total: a degraded answer, or a server-side filter whose total
 * counts rows the answer never had.
 */
export function welcomeRecommendedCount(args: { isDegraded: boolean; totalCount: number | null; loaded: number; totalCountScope?: "matched" | "unfiltered_estimate" }): number | null {
  // Unknown total (country filter applied server-side, or a degraded answer that reported none): the loaded
  // subset is not a total, so claim no number at all.
  if (args.isDegraded || args.totalCountScope === "unfiltered_estimate" || args.totalCount === null) return null;
  return Math.min(args.totalCount || args.loaded, 30);
}
