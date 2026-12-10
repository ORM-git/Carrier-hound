// @vitest-environment jsdom
// Owner report, 11 Dec: the landing hero came up as an empty blue block, with the "Jobs Scanned" numbers
// below it rendering normally. The reveal (`loaded` on <html>) used to be the last line of init, so a throw
// anywhere above it left the headline, subtitle and job-card deck at opacity 0 until a reload.
//
// Two paths are pinned here, and they must stay distinguishable: the honest path (init completes, start()
// reveals after the fonts/900ms gate) and the fallback (init threw, or the tab was hidden when the frame was
// due). The fallback refuses to act for the first 1000ms precisely so it can never be mistaken for the
// honest path, which is what lets these tests tell them apart.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initCareerMonkeLandingV2 } from "../careermonke-landing-v2-runtime";

/** The counters are built as nodes, not markup: the repo's static sink audit forbids writing HTML strings. */
const counter = (to: string, suf: string) => {
  const span = document.createElement("span");
  span.className = "tnum";
  span.setAttribute("data-to", to);
  span.setAttribute("data-suf", suf);
  span.textContent = to + suf;
  return span;
};

const buildPage = () => {
  const root = document.createElement("div");
  root.className = "cmv2";
  const hero = document.createElement("section");
  hero.className = "hero";
  hero.id = "top";
  hero.append(counter("3", "x"), counter("94", "%"));
  root.append(hero);
  for (const face of ["old", "new"]) {
    const el = document.createElement("div");
    el.className = `vs-face ${face}`;
    el.append(document.createElement("span"));
    root.append(el);
  }
  document.body.replaceChildren(root);
};

/** Any id the owner's script asks for resolves to this, so the honest path can run to its end. */
const anyElement = () => {
  const el: any = {
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    textContent: "",
    offsetHeight: 0,
    offsetWidth: 0,
    get firstElementChild() {
      return anyElement();
    },
    cloneNode: () => anyElement(),
    querySelector: () => anyElement(),
    querySelectorAll: () => [],
    closest: () => null,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    setAttribute() {},
    animate: () => ({ cancel() {}, play() {} }),
    getAnimations: () => [],
  };
  return el;
};

let cleanup: (() => void) | undefined;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.className = "";
  buildPage();
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => window.setTimeout(() => fn(0), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.documentElement.className = "";
});

const loaded = () => document.documentElement.classList.contains("loaded");

describe("the honest path still reveals on its own schedule", () => {
  it("completes init without a warning and reveals from start(), well before the fallback could", async () => {
    const el = anyElement();
    // The map demo needs real SVG path measurement; it is not what this test is about, so it stays absent.
    vi.spyOn(document, "getElementById").mockImplementation((id: string) => (id === "map" ? null : el));
    cleanup = initCareerMonkeLandingV2();
    expect(loaded()).toBe(false);

    await vi.advanceTimersByTimeAsync(100); // past the fonts/900ms race and one frame, short of the 1000ms guard
    expect(warn).not.toHaveBeenCalled();
    expect(loaded()).toBe(true);
  });
});

describe("the fallback covers what the honest path cannot", () => {
  const breakInit = () => {
    vi.spyOn(document, "getElementById").mockImplementation(() => {
      throw new Error("boom");
    });
  };

  it("reveals the hero and restores a zeroed counter when init throws part-way", () => {
    breakInit();
    const stat = document.querySelector<HTMLElement>("[data-to]")!;
    stat.textContent = "0x"; // the placeholder init writes before it reveals
    cleanup = initCareerMonkeLandingV2();

    vi.advanceTimersByTime(100);
    expect(loaded()).toBe(false); // the fallback never races the honest path
    vi.advanceTimersByTime(2000);
    expect(loaded()).toBe(true);
    expect(stat.textContent).toBe("3x");
    expect(warn).toHaveBeenCalled();
  });

  it("catches up when the tab was hidden and comes back", () => {
    breakInit();
    cleanup = initCareerMonkeLandingV2();
    let state: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1100);
    state = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(loaded()).toBe(true);
  });

  it("ignores a pageshow that is not a bfcache restore", () => {
    breakInit();
    cleanup = initCareerMonkeLandingV2();
    vi.advanceTimersByTime(1100);
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(loaded()).toBe(false);
  });
});

describe("unmount takes the fallback with it", () => {
  it("does not put `loaded` back on <html> after cleanup", () => {
    vi.spyOn(document, "getElementById").mockImplementation(() => {
      throw new Error("boom");
    });
    cleanup = initCareerMonkeLandingV2();
    cleanup();
    cleanup = undefined;
    vi.advanceTimersByTime(3000);
    expect(loaded()).toBe(false);
  });
});
