// @vitest-environment jsdom
import React from "react";
import fs from "fs";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AppIconRail from "../AppIconRail";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn() }) }));

// Short laptop viewports: the fixed cookie notice must not sit on top of the rail's bottom Settings link,
// and the desktop auth card must leave room for the page header so its last row stays inside the viewport.
afterEach(() => cleanup());

describe("fit on short Mac viewports", () => {
  it("rail bottom is offset by the live cookie-notice height", () => {
    window.matchMedia = vi.fn().mockImplementation((q: string) => ({ matches: false, media: q, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), onchange: null, dispatchEvent: vi.fn() }));
    render(<AppIconRail />);
    const cls = screen.getByTestId("app-icon-rail").className;
    expect(cls).toContain("bottom-[var(--cm-cookie-notice-height,0px)]");
    expect(cls).not.toMatch(/(^|\s)bottom-0(\s|$)/);
  });

  for (const f of ["login", "signup"]) {
    it(`${f} desktop card max-height leaves room for the header`, () => {
      const src = fs.readFileSync(path.join(process.cwd(), `src/app/${f}/page.tsx`), "utf8");
      expect(src).toContain("sm:max-h-[calc(100vh-8rem)]");
      expect(src).not.toContain("sm:max-h-[calc(100vh-32px)]");
    });
  }
});

describe("radar globe on short viewports", () => {
  it("min-height never exceeds the space under the 56px top bar (container clips overflow)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/JobRadarGlobe.tsx"), "utf8");
    expect(src).toContain("min-h-[min(580px,calc(100vh-56px))]");
    expect(src).not.toContain("min-h-[580px]");
  });
});
