// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { isTouchPrimary, focusSearchUnlessTouch } from "../touchFocus";

const stubMatchMedia = (coarse: boolean | "throw" | "missing") => {
  if (coarse === "missing") { (window as any).matchMedia = undefined; return; }
  (window as any).matchMedia = vi.fn((q: string) => {
    if (coarse === "throw") throw new Error("boom");
    return { matches: coarse && q.includes("coarse"), media: q };
  });
};
afterEach(() => { delete (window as any).matchMedia; });

describe("focusSearchUnlessTouch", () => {
  const mk = () => {
    const input = document.createElement("input");
    const fallback = document.createElement("button");
    document.body.append(input, fallback);
    return { input, fallback };
  };
  it("desktop (fine pointer): focuses the search input", () => {
    stubMatchMedia(false);
    const { input, fallback } = mk();
    focusSearchUnlessTouch(input, fallback);
    expect(document.activeElement).toBe(input);
  });
  it("touch (coarse pointer): leaves the search input alone and focuses the fallback", () => {
    stubMatchMedia(true);
    const { input, fallback } = mk();
    focusSearchUnlessTouch(input, fallback);
    expect(document.activeElement).toBe(fallback);
    expect(document.activeElement).not.toBe(input);
  });
  it("touch with no fallback: focuses nothing", () => {
    stubMatchMedia(true);
    const { input } = mk();
    focusSearchUnlessTouch(input, null);
    expect(document.activeElement).not.toBe(input);
  });
  it("no matchMedia or a throwing matchMedia: behaves as desktop", () => {
    stubMatchMedia("missing");
    expect(isTouchPrimary()).toBe(false);
    stubMatchMedia("throw");
    expect(isTouchPrimary()).toBe(false);
  });
});
