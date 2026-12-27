// @vitest-environment jsdom
// Landing section tracking (PostHog agent spec, 18 Dec): landing_section_viewed once per section per page load,
// on first entry at 15 percent visible. Driven through the real landing page, not the component in isolation, so
// the selectors are the page's own and a markup change that moves a section breaks this test rather than the data.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("@/components/landing/careermonke-landing-v2-runtime", () => ({ initCareerMonkeLandingV2: () => () => {} }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => null,
  getUserPreferences: async () => null,
  saveUserPreferences: async () => undefined,
  signOutUser: async () => undefined,
}));
const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

type Entry = { target: Element; isIntersecting: boolean; intersectionRatio: number };

class FakeObserver {
  static instances: FakeObserver[] = [];
  targets: Element[] = [];
  constructor(
    private callback: (entries: Entry[]) => void,
    readonly options: IntersectionObserverInit
  ) {
    FakeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve(target: Element) {
    this.targets = this.targets.filter((t) => t !== target);
  }
  disconnect() {
    this.targets = [];
  }
  fire(target: Element, ratio: number, isIntersecting = ratio > 0) {
    this.callback([{ target, isIntersecting, intersectionRatio: ratio }]);
  }
}

// The landing page runs more than one observer (the job-hub counters use their own), so pick ours by its threshold.
const trackerObservers = () => FakeObserver.instances.filter((o) => o.options.threshold === 0.15);
const classes = () => trackerObservers()[0].targets.map((el) => el.className.split(" ")[0]);

async function openLanding() {
  const { default: LandingPage } = await import("@/app/page");
  render(<LandingPage />);
  const observer = trackerObservers()[0];
  expect(observer).toBeTruthy();
  return { LandingPage, observer };
}

beforeEach(() => {
  vi.resetModules();
  FakeObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  ph.phCapture.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("landing section tracking", () => {
  it("observes the nine sections the page has, in DOM order, at a 15 percent threshold", async () => {
    const { observer } = await openLanding();
    expect(observer.options.threshold).toBe(0.15);
    // The page's order: the job hub right after the hero, compare before features, and the wall before the faq.
    expect(classes()).toEqual(["hero", "cm-jobhub", "grind", "hunt", "proof", "founder", "wall", "faq", "cta"]);
  });

  it("fires once per section on first entry, with the section name and the path", async () => {
    const { observer } = await openLanding();
    for (const target of [...observer.targets]) observer.fire(target, 0.2);
    expect(ph.phCapture.mock.calls.map(([, props]) => (props as { section: string }).section)).toEqual([
      "hero",
      "cm-jobhub",
      "compare",
      "features",
      "reviews",
      "founder",
      "wall",
      "faq",
      "preview",
    ]);
    expect(ph.phCapture).toHaveBeenCalledWith("landing_section_viewed", { section: "hero", path: "/" });
    // Nothing else rides along: no index, no scroll depth, no timing.
    for (const [, props] of ph.phCapture.mock.calls) expect(Object.keys(props as object).sort()).toEqual(["path", "section"]);
  });

  it("stays quiet below 15 percent, on a not-intersecting entry, and on the second entry", async () => {
    const { observer } = await openLanding();
    const hero = observer.targets[0];
    observer.fire(hero, 0.14);
    expect(ph.phCapture).not.toHaveBeenCalled();
    observer.fire(hero, 0.2, false);
    expect(ph.phCapture).not.toHaveBeenCalled();
    observer.fire(hero, 0.15);
    expect(ph.phCapture).toHaveBeenCalledTimes(1);
    observer.fire(hero, 0.9);
    expect(ph.phCapture).toHaveBeenCalledTimes(1);
  });

  it("does not count a section twice when the page mounts again in the same load", async () => {
    const { LandingPage, observer } = await openLanding();
    const hero = observer.targets[0];
    observer.fire(hero, 0.3);
    expect(ph.phCapture).toHaveBeenCalledTimes(1);
    cleanup();
    render(<LandingPage />);
    const second = trackerObservers().at(-1)!;
    expect(second).not.toBe(observer);
    second.fire(second.targets[0], 0.3);
    expect(ph.phCapture).toHaveBeenCalledTimes(1);
  });
});
