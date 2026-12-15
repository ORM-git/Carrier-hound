import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const middleware = readFileSync(resolve(__dirname, "../../../middleware.ts"), "utf8");

// Bug 12: an account that never finished onboarding reached the full feed by typing /jobs.
// These are wiring assertions over the middleware source. They are not the behaviour: the gate once sat
// inside the public-route branch and never ran at all, and every assertion here stayed green. The
// behavioural tests in jobsOnboardingGateFailsOpen.test.ts are what prove the gate fires and fails open.
// Keep both: this catches a shape change, that catches a dead gate.
describe("/jobs onboarding gate wiring", () => {
  it("uses the tri-state evaluator, not the boolean", () => {
    expect(middleware).toContain("evaluateAccountOnboarding");
    expect(middleware).toMatch(/state === "incomplete"/);
    expect(middleware).toMatch(/state === "completed"/);
  });

  it("gates the feed page only, and only for a request that carries a session", () => {
    expect(middleware).toContain('pathname === "/jobs"');
    expect(middleware).toContain("hasSupabaseAuthCookie(request)");
  });

  it("sends an unfinished profile to onboarding and carries the destination", () => {
    expect(middleware).toContain("onboardingRedirectFor(`${pathname}${search}`)");
  });

  it("fails open: the only redirect in the gate is the incomplete branch", () => {
    const start = middleware.indexOf('if (pathname === "/jobs"');
    const end = middleware.indexOf("// 4a. Onboarding route guard", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const gate = middleware.slice(start, end);
    const redirects = gate.split("NextResponse.redirect").length - 1;
    expect(redirects).toBe(1);
    const incompleteAt = gate.indexOf('state === "incomplete"');
    const redirectAt = gate.indexOf("NextResponse.redirect");
    expect(redirectAt).toBeGreaterThan(incompleteAt);
    expect(incompleteAt).toBeGreaterThan(-1);
  });

  it("caches only a positive answer", () => {
    const start = middleware.indexOf('if (pathname === "/jobs"');
    const end = middleware.indexOf("// 4a. Onboarding route guard", start);
    const gate = middleware.slice(start, end);
    const completedAt = gate.indexOf('state === "completed"');
    const setAt = gate.indexOf("response.cookies.set(ONBOARDING_DONE_COOKIE");
    expect(setAt).toBeGreaterThan(completedAt);
    expect(completedAt).toBeGreaterThan(-1);
  });
});
