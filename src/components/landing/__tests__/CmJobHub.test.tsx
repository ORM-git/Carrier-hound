// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CmJobHub from "../CmJobHub";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("CmJobHub", () => {
  it("renders the owner's copy with static numbers and no extra text", () => {
    const { container } = render(<CmJobHub />);
    expect(container.textContent).toBe("We have a jobfor you!Jobs Scanned4,800,000Jobs Added Today410,000");
    expect(container.querySelectorAll("dd")).toHaveLength(2);
  });
  it("counts up on view (his script) and cleans up on unmount, restoring the final numbers", () => {
    let cb: ((e: unknown[]) => void) | undefined; const disconnect = vi.fn();
    vi.stubGlobal("IntersectionObserver", class { constructor(c: (e: unknown[]) => void) { cb = c; } observe() {} unobserve() {} disconnect = disconnect; });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const raf = vi.fn(() => 1); const caf = vi.fn(); vi.stubGlobal("requestAnimationFrame", raf); vi.stubGlobal("cancelAnimationFrame", caf);
    const { container, unmount } = render(<CmJobHub />);
    const dd = container.querySelector("dd")!;
    // The real number stays in place until the count-up actually starts: a counter that never becomes
    // visible used to be left at 0 forever (owner report, 11 Dec).
    expect(dd.textContent).toBe("4,800,000");
    cb!([{ isIntersecting: true, target: dd }]);
    expect(dd.textContent).toBe("0");
    expect(raf).toHaveBeenCalled();
    unmount();
    expect(disconnect).toHaveBeenCalled(); expect(caf).toHaveBeenCalled();
    expect(dd.textContent).toBe("4,800,000");
  });
  it("never leaves a counter at zero when the section is never seen", () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const { container } = render(<CmJobHub />);
    const dds = Array.from(container.querySelectorAll("dd")).map((d) => d.textContent);
    expect(dds).toEqual(["4,800,000", "410,000"]);
  });
  it("keeps final numbers with reduced motion", () => {
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { container } = render(<CmJobHub />);
    expect(container.querySelectorAll("dd")[1].textContent).toBe("410,000");
  });
});
