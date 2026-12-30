// @vitest-environment jsdom
/**
 * Owner, 30 Dec 2026: "it should be a part that sign up ke baad catagory then demo .. if it deleted still also" - every
 * fresh signup chooses a category and then sees the five follow-up steps, and a reader whose account was deleted and who
 * comes back is a fresh signup, so they get them too.
 *
 * Three things have to hold for that, and each has a cell here:
 *   - the category step knows a signup's arrival from the gate's, and only the signup's pick opens the tour;
 *   - the mark is spent once the reader has answered the step, so it cannot follow them through the funnel;
 *   - the browser's "tour taken" stamp does not outlive the reader who set it, which is what a fresh signup clears.
 *
 * The gate's arrival is the one that must not change: a signed-in reader sent here for a category keeps the feed and the
 * window its pick leads to, exactly as on 29 Dec.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEMO_TOUR_DONE_KEY,
  categoryStepHref,
  clearSignupCategoryArrival,
  consumeSignupCategoryArrival,
  demoTourAfterCategoryPick,
  forgetDemoTourTaken,
  isSignupCategoryArrival,
  markSignupCategoryArrival,
} from "@/lib/demo/demoFunnel";

describe("the category step's two arrivals", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it("leaves the gate's arrival exactly as it is: no mark, and a pick that continues to the feed", () => {
    expect(isSignupCategoryArrival()).toBe(false);
    expect(demoTourAfterCategoryPick({ signupArrival: isSignupCategoryArrival(), next: "/jobs" })).toBeNull();
  });

  it("opens the tour for a fresh signup heading for the feed", () => {
    markSignupCategoryArrival();
    expect(isSignupCategoryArrival()).toBe(true);
    expect(demoTourAfterCategoryPick({ signupArrival: isSignupCategoryArrival(), next: "/jobs" })).toBe("/jobs");
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "/jobs?id=fx-1" })).toBe("/jobs?id=fx-1");
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "/jobs/123" })).toBe("/jobs/123");
  });

  it("keeps the promised chain for a signup heading anywhere else", () => {
    // The tour's own end has one destination it can hand a reader back to - the feed. Any other destination keeps the
    // chain the signup was promised (setup, then plans, then that page), so the pick leaves as it always has.
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "/settings" })).toBeNull();
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "/onboarding?next=%2Fpricing%3Fnext%3D%252Fsettings" })).toBeNull();
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "" })).toBeNull();
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: null })).toBeNull();
  });

  it("refuses a destination that is not a same-site path", () => {
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "//evil.example/jobs" })).toBeNull();
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "https://evil.example/jobs" })).toBeNull();
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "/jobs\\..\\x" })).toBeNull();
    // The prefix is the path, not a substring of one.
    expect(demoTourAfterCategoryPick({ signupArrival: true, next: "/jobsboard" })).toBeNull();
  });

  it("consumes the mark on entry, so an abandoned step leaves nothing for a later gate arrival to find", () => {
    // The leak this closes: sign up, reach the category step, leave without picking. The mark used to stay set for the
    // rest of the tab, and the next reader to reach this step in it - one who came through the gate, signed in, never
    // signed up here - would have toured on somebody else's signup.
    markSignupCategoryArrival();
    const signupArrival = consumeSignupCategoryArrival();
    expect(signupArrival).toBe(true);
    expect(demoTourAfterCategoryPick({ signupArrival, next: "/jobs" })).toBe("/jobs");
    // No pick happened. The key is already gone, so the next arrival in this tab reads a gate arrival.
    expect(isSignupCategoryArrival()).toBe(false);
    const laterGateArrival = consumeSignupCategoryArrival();
    expect(laterGateArrival).toBe(false);
    expect(demoTourAfterCategoryPick({ signupArrival: laterGateArrival, next: "/jobs" })).toBeNull();
  });

  it("is spent once the reader has answered the step, whichever way the answer went", () => {
    markSignupCategoryArrival();
    clearSignupCategoryArrival();
    expect(isSignupCategoryArrival()).toBe(false);
  });

  it("does not change the category step's address", () => {
    // The gate builds the same URL, and every link and assertion in the funnel is written against this shape. The mark
    // travels in session storage precisely so that this string cannot move.
    expect(categoryStepHref("/jobs")).toBe("/demo?phase=category&next=%2Fjobs");
    expect(categoryStepHref("/onboarding?next=%2Fjobs")).toBe(
      "/demo?phase=category&next=%2Fonboarding%3Fnext%3D%252Fjobs"
    );
  });
});

describe("the browser's tour stamp", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("is cleared by a fresh signup, so the next reader in this browser is not told the tour is behind them", () => {
    window.localStorage.setItem(DEMO_TOUR_DONE_KEY, "1");
    forgetDemoTourTaken();
    expect(window.localStorage.getItem(DEMO_TOUR_DONE_KEY)).toBeNull();
  });

  it("leaves every other key in this browser alone", () => {
    window.localStorage.setItem(DEMO_TOUR_DONE_KEY, "1");
    window.localStorage.setItem("cm.demo.tourDismissed.v1", "1");
    forgetDemoTourTaken();
    expect(window.localStorage.getItem("cm.demo.tourDismissed.v1")).toBe("1");
  });

  it("is harmless when there is no stamp to clear", () => {
    expect(() => forgetDemoTourTaken()).not.toThrow();
    expect(window.localStorage.getItem(DEMO_TOUR_DONE_KEY)).toBeNull();
  });
});
