/**
 * Owner gate: does filtering by company name require a paid account?
 *
 * Filtering by employer narrows the feed to rows from that company, which effectively confirms a company
 * name the paywall keeps masked for Free accounts. That is why the server applied `company` only for Pro
 * (owner, 6 Dec) and why the drawer and the phone sheet showed a lock instead of the control.
 *
 * Owner, 12 Dec: the lock comes off - a Free account can filter by company. The rule stays here, in one
 * place, and every call site reads it: the search route, the recommended route, and the client surfaces.
 * Flipping this back to true restores the old behaviour everywhere with no other edit.
 */
export const COMPANY_FILTER_REQUIRES_PRO = false;

/** True when this account may filter by company: either the gate is off, or the account is paid. */
export function companyFilterAllowed(isPro: boolean): boolean {
  return !COMPANY_FILTER_REQUIRES_PRO || isPro;
}
