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

  it("every redirect in the gate is inside the incomplete branch", () => {
    const start = middleware.indexOf('if (pathname === "/jobs"');
    const end = middleware.indexOf("// 4a. Onboarding route guard", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const gate = middleware.slice(start, end);
    const incompleteAt = gate.indexOf('state === "incomplete"');
    expect(incompleteAt).toBeGreaterThan(-1);
    // This test used to count the redirects and expect exactly one. A count is the weaker assertion: it passes
    // whenever the total happens to match, so a redirect added above the branch that is supposed to own it stays
    // green as long as another one disappears somewhere else. What the count was standing in for is the position -
    // the gate fails open because every exit it has sits inside the incomplete branch - so that is what is asserted
    // now, for every redirect rather than for the first one.
    const redirects = [...gate.matchAll(/NextResponse\.redirect/g)].map((match) => match.index ?? -1);
    expect(redirects.length, "the gate must still redirect somewhere, or this asserts nothing").toBeGreaterThan(0);
    for (const at of redirects) expect(at).toBeGreaterThan(incompleteAt);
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
