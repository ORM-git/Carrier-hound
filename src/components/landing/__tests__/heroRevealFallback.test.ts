// @vitest-environment jsdom
// Owner report, 11 Dec: the landing hero came up as an empty blue block, with the "Jobs Scanned" numbers
// below it rendering normally. The reveal (`loaded` on <html>) used to be the last line of init, so a throw
// anywhere above it left the headline, subtitle and job-card deck at opacity 0 until a reload.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initCareerMonkeLandingV2 } from "../careermonke-landing-v2-runtime";

const html = () =>
  `<div class="cmv2"><section class="hero" id="top"><span class="tnum" data-to="3" data-suf="x">3x</span>` +
  `<span class="tnum" data-to="94" data-suf="%">94%</span></section></div>`;

let cleanup: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.className = "";
  document.body.innerHTML = html();
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => window.setTimeout(() => fn(0), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  document.documentElement.className = "";
});

const flush = () => {
  vi.advanceTimersByTime(2000);
};

describe("the hero reveal survives a failed init", () => {
  it("reveals the hero and restores a zeroed counter when init throws part-way", () => {
    // The first thing init touches. A throw here is what any upstream failure looks like.
    vi.spyOn(document, "getElementById").mockImplementation(() => {
      throw new Error("boom");
    });
    const stat = document.querySelector<HTMLElement>("[data-to]")!;
    stat.textContent = "0x"; // the placeholder init writes before it reveals
    expect(document.documentElement.classList.contains("loaded")).toBe(false);

    cleanup = initCareerMonkeLandingV2();
    expect(document.documentElement.classList.contains("loaded")).toBe(false); // not before its moment
    flush();

    expect(document.documentElement.classList.contains("loaded")).toBe(true);
    expect(stat.textContent).toBe("3x");
  });

  it("catches up when the page is shown again, without waiting for the timer", () => {
    vi.spyOn(document, "getElementById").mockImplementation(() => {
      throw new Error("boom");
    });
    cleanup = initCareerMonkeLandingV2();
    expect(document.documentElement.classList.contains("loaded")).toBe(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.documentElement.classList.contains("loaded")).toBe(true);
  });

  it("leaves the honest path alone: a clean init still ends revealed", () => {
    cleanup = initCareerMonkeLandingV2();
    flush();
    expect(document.documentElement.classList.contains("loaded")).toBe(true);
  });
});
