import fs from "node:fs";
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

  it("non-Pro tap shows the same lock screen as the Radar/Tracker nav tap (owner, 5 Dec; one component, 10 Dec)", () => {
    const page = fs.readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain("shouldShowUpgradeOnTap({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })");
    expect(page).toContain("setJobTapUpgradeOpen(true)");
    expect(page).toContain('data-testid="job-tap-upgrade-screen"');
    expect(page).toContain('<ProLockScreen kind="jobs" onBack={handleUpgradeBackToList} />');
    expect(page).not.toContain("NON_PRO_TAP_TARGET");
    expect(page).not.toContain('router.push("/pricing")');
    expect(page).toContain("setAccessContextReady(true)");
  });
});
