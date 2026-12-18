// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => capture(...a) }));

import LandingSectionTracking, { LANDING_SECTIONS, SECTION_EVENT, scrollPercent } from "@/components/landing/LandingSectionTracking";

// A controllable IntersectionObserver: the test decides which sections "enter" and in what order.
type Cb = (entries: Array<{ isIntersecting: boolean; target: { id: string } }>) => void;
let callbacks: Cb[] = [];
let observed: string[] = [];

class FakeObserver {
  cb: Cb;
  constructor(cb: Cb) { this.cb = cb; callbacks.push(cb); }
  observe(el: { id: string }) { observed.push(el.id); }
  disconnect() {}
  unobserve() {}
  takeRecords() { return []; }
}

const mount = () => {
  const holder = document.createElement("div");
  for (const id of LANDING_SECTIONS) {
    const section = document.createElement("section");
    section.id = id;
    holder.appendChild(section);
  }
  document.body.appendChild(holder);
  render(React.createElement(LandingSectionTracking));
  return holder;
};

beforeEach(() => {
  capture.mockReset();
  callbacks = [];
  observed = [];
  (globalThis as any).IntersectionObserver = FakeObserver;
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("landing section tracking", () => {
  it("observes every named section in the markup", () => {
    mount();
    expect(observed).toEqual([...LANDING_SECTIONS]);
  });

  it("fires once per section, with the section and the scroll percentage and nothing else", () => {
    mount();
    callbacks[0]([{ isIntersecting: true, target: { id: "features" } }]);
    expect(capture).toHaveBeenCalledTimes(1);
    const [event, props] = capture.mock.calls[0];
    expect(event).toBe(SECTION_EVENT);
    expect(Object.keys(props).sort()).toEqual(["scroll_pct", "section"]);
    expect(props.section).toBe("features");
    expect(typeof props.scroll_pct).toBe("number");
  });

  it("does not fire twice for a section that scrolls back into view", () => {
    mount();
    callbacks[0]([{ isIntersecting: true, target: { id: "compare" } }]);
    callbacks[0]([{ isIntersecting: false, target: { id: "compare" } }]);
    callbacks[0]([{ isIntersecting: true, target: { id: "compare" } }]);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("reports a scroll percentage between 0 and 100", () => {
    expect(scrollPercent()).toBeGreaterThanOrEqual(0);
    expect(scrollPercent()).toBeLessThanOrEqual(100);
  });
});
