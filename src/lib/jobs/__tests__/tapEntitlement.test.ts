import { describe, expect, it } from "vitest";
import { shouldShowUpgradeOnTap } from "../tapEntitlement";

describe("shouldShowUpgradeOnTap", () => {
  it("guest after context load gets the upgrade screen", () => {
    expect(shouldShowUpgradeOnTap({ contextReady: true, isPro: false, isProDefinitive: false, signedIn: false })).toBe(true);
  });
  it("known Free signed-in user gets the upgrade screen", () => {
    expect(shouldShowUpgradeOnTap({ contextReady: true, isPro: false, isProDefinitive: true, signedIn: true })).toBe(true);
  });
  it("Pro keeps the detail", () => {
    expect(shouldShowUpgradeOnTap({ contextReady: true, isPro: true, isProDefinitive: true, signedIn: true })).toBe(false);
  });
  it("signed-in with unknown plan falls through to detail", () => {
    expect(shouldShowUpgradeOnTap({ contextReady: true, isPro: false, isProDefinitive: false, signedIn: true })).toBe(false);
  });
  it("tap before the initial context resolves never shows the paywall (isPro still default false)", () => {
    expect(shouldShowUpgradeOnTap({ contextReady: false, isPro: false, isProDefinitive: false, signedIn: false })).toBe(false);
    expect(shouldShowUpgradeOnTap({ contextReady: false, isPro: false, isProDefinitive: true, signedIn: true })).toBe(false);
  });
  it("Pro tapping early (plan not yet applied) keeps the detail", () => {
    expect(shouldShowUpgradeOnTap({ contextReady: false, isPro: false, isProDefinitive: false, signedIn: true })).toBe(false);
  });

  // The behaviour half of this file moved on 15 Dec, when the tap path changed shape: the tap no longer calls
  // shouldShowUpgradeOnTap at the call site, it goes through openTapUpgrade behind canOpenJobDetail. A source-text
  // assertion on the old call site would now pass for the wrong reason, so the rule it protected is asserted on the
  // rendered page instead - src/app/jobs/__tests__/freeNoJobDetail.test.tsx, "a known-Free signed-in reader's tap
  // opens the upgrade screen and never navigates to pricing". The pure cases above are unchanged and still cover the
  // predicate itself.

});
