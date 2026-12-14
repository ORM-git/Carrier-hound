import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { shouldShowUpgradeOnTap } from "../tapEntitlement";

/** The body of the job-card tap handler, so a rule about taps is asserted on the code that handles taps. */
function tapHandlerSource(page: string): string {
  const start = page.indexOf("const handleSelectJob");
  if (start < 0) throw new Error("handleSelectJob is gone: the tap path this test protects no longer exists under that name");
  const rest = page.slice(start + 1);
  const end = rest.search(/\n  (?:const|function|useEffect|useCallback) /);
  return end < 0 ? rest : rest.slice(0, end);
}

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

  it("non-Pro tap shows the same full-page upgrade screen as the Radar/Tracker nav tap (owner, 5 Dec)", () => {
    const page = fs.readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain("shouldShowUpgradeOnTap({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })");
    expect(page).toContain("setJobTapUpgradeOpen(true)");
    expect(page).toContain('data-testid="job-tap-upgrade-screen"');
    expect(page).toContain("<ProUpgradeScreen");
    expect(page).toContain("setAccessContextReady(true)");

    // The no-pricing-navigation half of the rule is asserted on the TAP HANDLER, not on the whole file. Scanning the
    // file was fine until the demo grew its own, separately-instructed hand-off to pricing (owner, 15 Dec: the demo
    // ends at the pricing page), which is a different caller with a different reason. The rule protected here is "a
    // non-Pro TAP must never navigate to pricing", and it still fails loudly if the tap path ever does it.
    const tap = tapHandlerSource(page);
    expect(tap).not.toContain('router.push("/pricing")');
    expect(tap).not.toContain("NON_PRO_TAP_TARGET");
    expect(tap).toContain("setJobTapUpgradeOpen(true)");
  });
});
