import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const middleware = readFileSync(resolve(__dirname, "../../../middleware.ts"), "utf8");

// Bug 12: an account that never finished onboarding reached the full feed by typing /jobs.
// The gate lives in the middleware because /jobs is a public route; this pins the wiring, since the
// middleware itself has no unit harness in this repo. Live behaviour is checked on careermonke.com.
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
    const end = middleware.indexOf("return NextResponse.next();", start);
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
    const end = middleware.indexOf("return NextResponse.next();", start);
    const gate = middleware.slice(start, end);
    const completedAt = gate.indexOf('state === "completed"');
    const setAt = gate.indexOf("response.cookies.set(ONBOARDING_DONE_COOKIE");
    expect(setAt).toBeGreaterThan(completedAt);
    expect(completedAt).toBeGreaterThan(-1);
  });
});
