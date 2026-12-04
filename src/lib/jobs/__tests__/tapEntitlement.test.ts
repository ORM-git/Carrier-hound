import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { NON_PRO_TAP_TARGET, shouldRedirectToPricing } from "../tapEntitlement";

describe("shouldRedirectToPricing", () => {
  it("guest after context load goes to pricing", () => {
    expect(shouldRedirectToPricing({ contextReady: true, isPro: false, isProDefinitive: false, signedIn: false })).toBe(true);
  });
  it("known Free signed-in user goes to pricing", () => {
    expect(shouldRedirectToPricing({ contextReady: true, isPro: false, isProDefinitive: true, signedIn: true })).toBe(true);
  });
  it("Pro keeps the detail", () => {
    expect(shouldRedirectToPricing({ contextReady: true, isPro: true, isProDefinitive: true, signedIn: true })).toBe(false);
  });
  it("signed-in with unknown plan falls through to detail", () => {
    expect(shouldRedirectToPricing({ contextReady: true, isPro: false, isProDefinitive: false, signedIn: true })).toBe(false);
  });
  it("tap before the initial context resolves never redirects (isPro still default false)", () => {
    expect(shouldRedirectToPricing({ contextReady: false, isPro: false, isProDefinitive: false, signedIn: false })).toBe(false);
    expect(shouldRedirectToPricing({ contextReady: false, isPro: false, isProDefinitive: true, signedIn: true })).toBe(false);
  });
  it("Pro tapping early (plan not yet applied) is not redirected", () => {
    expect(shouldRedirectToPricing({ contextReady: false, isPro: false, isProDefinitive: false, signedIn: true })).toBe(false);
  });

  it("non-Pro tap target is the starting page, not pricing", () => {
    expect(NON_PRO_TAP_TARGET).toBe("/");
    const page = fs.readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain("router.push(NON_PRO_TAP_TARGET)");
    expect(page).not.toContain('router.push("/pricing")');
  });

  it("jobs page routes taps through the helper with the context-ready flag", () => {
    const page = fs.readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain("shouldRedirectToPricing({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })");
    expect(page).toContain("setAccessContextReady(true)");
  });
});
