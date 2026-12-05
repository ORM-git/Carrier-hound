// Job tap gating. Non-Pro visitors see the same full-page upgrade screen that the Radar and
// Tracker nav taps show (ProUpgradeScreen; owner, 5 Dec), but only once the plan is actually
// known: isPro starts false until the entitlement fetch resolves, so an early tap by a paying
// user must fall through to the normal detail path instead of hitting the paywall.
export interface TapEntitlementInput {
  /** Initial account + entitlement load finished (auth user and plan both resolved). */
  contextReady: boolean;
  isPro: boolean;
  /** Entitlement check returned a definitive answer (not a transient/unknown state). */
  isProDefinitive: boolean;
  signedIn: boolean;
}

export function shouldShowUpgradeOnTap({ contextReady, isPro, isProDefinitive, signedIn }: TapEntitlementInput): boolean {
  if (!contextReady) return false;
  if (isPro) return false;
  return isProDefinitive || !signedIn;
}
