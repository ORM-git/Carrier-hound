// Job tap routing. Non-Pro visitors go to the starting page, but only once the plan is actually known:
// isPro starts false until the entitlement fetch resolves, so an early tap by a paying user must
// fall through to the normal detail path instead of being sent to /pricing.
/** Where a non-Pro tap on a job goes (owner 4 Dec 17:29: the starting page, not /pricing). One constant. */
export const NON_PRO_TAP_TARGET = "/";

export interface TapEntitlementInput {
  /** Initial account + entitlement load finished (auth user and plan both resolved). */
  contextReady: boolean;
  isPro: boolean;
  /** Entitlement check returned a definitive answer (not a transient/unknown state). */
  isProDefinitive: boolean;
  signedIn: boolean;
}

export function shouldRedirectToPricing({ contextReady, isPro, isProDefinitive, signedIn }: TapEntitlementInput): boolean {
  if (!contextReady) return false;
  if (isPro) return false;
  return isProDefinitive || !signedIn;
}
