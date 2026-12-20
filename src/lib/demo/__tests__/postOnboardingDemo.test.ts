import { describe, expect, it } from "vitest";
import {
  POST_DEMO_DECISION_CEILING_MS,
  POST_ONBOARDING_DEMO_SINCE,
  postDemoOwnsFirstTour,
  resolvePostDemoGate,
  resolvePostDemoGateFromPage,
  resolvePostDemoOwner,
  isPostOnboardingDemoDismissed,
  keepDemoPool,
  markPostOnboardingDemoSeen,
  postOnboardingDemoKey,
  shouldRunPostOnboardingDemo,
} from "../postOnboardingDemo";

const base = { dismissed: false, enabled: true };
const justAfter = "2026-12-14T19:31:00.000Z";
const justBefore = "2026-12-14T19:29:00.000Z";
const longBefore = "2026-12-01T09:00:00.000Z";

describe("who gets the post-onboarding demo", () => {
  it("runs once for a reader who finished onboarding after the change", () => {
    expect(shouldRunPostOnboardingDemo({ ...base, onboardingCompletedAt: justAfter })).toBe(true);
  });

  it("is a boundary in the right place: one minute after the ship time is in, one minute before is out", () => {
    // The first cutoff here was midnight UTC, five hours in the future on the night it shipped, so every reader who
    // finished onboarding that night fell on the wrong side of it. This pins the boundary to the deploy, not a date.
    expect(shouldRunPostOnboardingDemo({ ...base, onboardingCompletedAt: justAfter })).toBe(true);
    expect(shouldRunPostOnboardingDemo({ ...base, onboardingCompletedAt: justBefore })).toBe(false);
  });

  it("does not run for a long-standing reader, however the marker looks", () => {
    expect(shouldRunPostOnboardingDemo({ ...base, onboardingCompletedAt: longBefore })).toBe(false);
  });

  it("does not run when the completion time is unknown, missing or unparseable", () => {
    for (const at of [null, undefined, "", "not a date"]) {
      expect(shouldRunPostOnboardingDemo({ ...base, onboardingCompletedAt: at })).toBe(false);
    }
  });

  it("does not run twice, or when the demo is switched off", () => {
    const at = justAfter;
    expect(shouldRunPostOnboardingDemo({ ...base, dismissed: true, onboardingCompletedAt: at })).toBe(false);
    expect(shouldRunPostOnboardingDemo({ ...base, enabled: false, onboardingCompletedAt: at })).toBe(false);
  });

  it("runs for a reader whose feed carries no scores at all, because the demo scores its own rows", () => {
    // Measured on live 15 Dec (careermonke demo 1245, build 71203997): the feed showed "Not scored yet" on every card
    // while the demo's own read returned ten scored rows. The old rule asked the feed, said no, and the reader got the
    // four-step welcome instead. The demo's precondition is the onboarding timestamp and its own rows, nothing else.
    expect(shouldRunPostOnboardingDemo({ ...base, onboardingCompletedAt: justAfter })).toBe(true);
  });

  it("is per account, and its key is not the old first-run one", () => {
    expect(postOnboardingDemoKey("u1")).not.toBe(postOnboardingDemoKey("u2"));
    expect(postOnboardingDemoKey("u1")).toContain("post_onboarding_demo");
  });

  it("outside a browser nothing is marked and nothing claims to be un-dismissed", () => {
    // jsdom is not enabled for this file: `window` is undefined, which is the server case.
    expect(typeof window).toBe("undefined");
    expect(isPostOnboardingDemoDismissed("u1")).toBe(true);
    expect(() => markPostOnboardingDemoSeen("u1")).not.toThrow();
  });

  it("the cutoff is a real instant", () => {
    expect(Number.isFinite(Date.parse(POST_ONBOARDING_DEMO_SINCE))).toBe(true);
  });
});

describe("what the page does while it waits for the feed", () => {
  it("waits only while the feed is loading", () => {
    expect(resolvePostDemoGate({ loading: true, rows: undefined })).toBe("wait");
    expect(resolvePostDemoGate({ loading: true, rows: 25 })).toBe("wait");
  });

  it("decides as soon as the feed has settled with rows, scored or not", () => {
    // The demo carries its own scores, so a settled feed with rows is the answer either way; the number is the feed's
    // business, not the demo's.
    expect(resolvePostDemoGate({ loading: false, rows: 25 })).toBe("ready");
    expect(resolvePostDemoGate({ loading: false, rows: 3 })).toBe("ready");

    // The page's own gate: a settled paint with no rows BEFORE the feed has been asked is a wait, not a final no.
    // Live on 81668d3a, an account that had just finished preferences and resume never got the tour because one
    // bootstrap paint read "not loading, zero rows" and resolved the decision to "none" for good.
    expect(resolvePostDemoGateFromPage({ loading: false, rows: 0, requestStartedAt: null })).toBe("wait");
    expect(resolvePostDemoGateFromPage({ loading: false, rows: 0, requestStartedAt: 1 })).toBe("none");
    expect(resolvePostDemoGateFromPage({ loading: true, rows: 0, requestStartedAt: 1 })).toBe("wait");
    expect(resolvePostDemoGateFromPage({ loading: false, rows: 25, requestStartedAt: 1 })).toBe("ready");
    expect(resolvePostDemoGate({ loading: false, rows: 0 })).toBe("none");
    expect(resolvePostDemoGate({ loading: false, rows: null })).toBe("none");
  });

  it("a settled feed with no rows is a NO, so the legacy welcome is not left waiting on a demo that will not come", () => {
    // This is the case that was broken: the reader got neither the demo nor the welcome.
    expect(resolvePostDemoGate({ loading: false, rows: 0 })).toBe("none");
    // "none" is exactly what the welcome effect requires before it opens (page.tsx: postDemoDecision !== "none").
  });
});

describe("who owns the reader's first tour", () => {
  it("lets the first answer win, whichever tour it names", () => {
    expect(resolvePostDemoOwner("pending", "demo")).toBe("demo");
    expect(resolvePostDemoOwner("pending", "none")).toBe("none");
  });

  it("never re-opens a settled decision, so a late demo cannot start behind an open welcome", () => {
    expect(resolvePostDemoOwner("none", "demo")).toBe("none");
    expect(resolvePostDemoOwner("demo", "none")).toBe("demo");
  });

  it("bounds the wait in the same family as the tour's own 2.5s anchor wait", () => {
    expect(POST_DEMO_DECISION_CEILING_MS).toBeGreaterThanOrEqual(2500);
    expect(POST_DEMO_DECISION_CEILING_MS).toBeLessThanOrEqual(5000);
  });
});

describe("who owns the first tour once the demo has already played", () => {
  it("keeps the legacy welcome shut for a reader who has already had the demo", () => {
    // Measured on live: the demo completed at 1440, and the next /jobs load opened the legacy welcome.
    expect(postDemoOwnsFirstTour({ run: false, alreadySeen: true })).toBe(true);
    expect(postDemoOwnsFirstTour({ run: true, alreadySeen: false })).toBe(true);
  });

  it("leaves the welcome to a reader the demo never applied to", () => {
    expect(postDemoOwnsFirstTour({ run: false, alreadySeen: false })).toBe(false);
  });
});

describe("keepDemoPool", () => {
  it("takes the first non-empty pool", () => {
    expect(keepDemoPool([], ["a", "b"])).toEqual(["a", "b"]);
  });

  it("keeps the pool it already has when a later feed page changes the top forty", () => {
    // Measured on live, 15 Dec: the second mint started 3ms after the feed's third page landed, because the pool was
    // recomputed from the feed and the session is keyed on it. The tour's ten are already on screen by then.
    expect(keepDemoPool(["a", "b", "c"], ["z", "a", "b"])).toEqual(["a", "b", "c"]);
  });

  it("does not freeze an empty pool: the first page that answers still becomes the pool", () => {
    expect(keepDemoPool([], [])).toEqual([]);
    expect(keepDemoPool([], ["a"])).toEqual(["a"]);
  });
});
