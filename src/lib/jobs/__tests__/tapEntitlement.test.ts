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

  it("non-Pro tap shows the same full-page upgrade screen as the Radar/Tracker nav tap (owner, 5 Dec)", () => {
    const page = fs.readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain("shouldShowUpgradeOnTap({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })");
    expect(page).toContain("setJobTapUpgradeOpen(true)");
    expect(page).toContain('data-testid="job-tap-upgrade-screen"');
    expect(page).toContain("<ProUpgradeScreen");
    expect(page).not.toContain("NON_PRO_TAP_TARGET");
    // Owner, 5 Dec: a JOB TAP opens the upgrade screen, it never redirects. Scope the assertion to that handler:
    // the page has other paid controls (the locked Company chip, owner 13 Dec) that legitimately send a reader to
    // /pricing, and a whole-file check would forbid them for the wrong reason.
    const tapAt = page.indexOf("const handleSelectJob");
    const tapHandler = page.slice(tapAt, tapAt + 2000);
    expect(tapHandler).not.toContain('router.push("/pricing")');
    expect(tapHandler).toContain("setJobTapUpgradeOpen(true)");
    expect(page).toContain("setAccessContextReady(true)");
  });
});
