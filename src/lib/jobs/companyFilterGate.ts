/**
 * Owner gate: does filtering by company name require a paid account?
 *
 * Filtering by employer narrows the feed to rows from that company, which effectively confirms a company
 * name the paywall keeps masked for Free accounts. That is why the server applied `company` only for Pro
 * (owner, 6 Dec) and why the drawer and the phone sheet showed a lock instead of the control.
 *
 * This is the 6 Dec policy, unchanged: company filtering is paid-only. What changed on 12 Dec is only that the
 * rule lives in one place. Every call site reads it - the search route, the recommended route, the desktop
 * drawer and the phone sheet - so the surfaces can no longer disagree, and whether a Free account may filter by
 * company is now one product decision in one line rather than a hunt through four files. It has been raised with
 * the owner; it has not been answered, so it stays true.
 */
export const COMPANY_FILTER_REQUIRES_PRO = true;

/** True when this account may filter by company: either the gate is off, or the account is paid. */
export function companyFilterAllowed(isPro: boolean): boolean {
  return !COMPANY_FILTER_REQUIRES_PRO || isPro;
}
