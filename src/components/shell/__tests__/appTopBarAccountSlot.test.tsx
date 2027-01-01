// @vitest-environment jsdom
// Owner, 1 Jan 2027: at 1280 /resume showed avatar, name, chevron, pill and /jobs showed the same bar without the
// name. These cells list what the bar draws for the account, in order, at a given width, on both pages.
// Put the `pathname !== "/jobs"` condition back around the name in AppTopBar and the 1280 cells go red.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const nav = vi.hoisted(() => ({ pathname: "/jobs" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar, { type TopBarTab } from "@/components/shell/AppTopBar";

const user = { id: "u1", email: "fixture.reader@example.invalid" } as any;
const tabs: TopBarTab[] = [{ id: "recommended", label: "Recommended", active: true, onClick: () => {} }];

/** jsdom has no stylesheet, so this reads the Tailwind display classes: the widest matching min-width one wins. */
const MIN: Record<string, number> = { sm: 640, md: 768, lg: 1024, xl: 1280 };
const DISPLAY = new Set(["hidden", "block", "inline", "flex", "inline-flex"]);
const shownAt = (el: Element, width: number): boolean => {
  for (let node: Element | null = el; node; node = node.parentElement) {
    let hidden = false;
    let rank = -1;
    for (const token of (node.getAttribute("class") || "").split(/\s+/)) {
      const [variant, value] = token.includes(":") ? token.split(":") : ["", token];
      if (!DISPLAY.has(value)) continue;
      const max = variant.startsWith("max-") ? MIN[variant.slice(4)] : undefined;
      const min = variant === "" ? 0 : max !== undefined ? 1 : MIN[variant];
      if (min === undefined || (max !== undefined ? width >= max : width < min) || min < rank) continue;
      rank = min;
      hidden = value === "hidden";
    }
    if (hidden) return false;
  }
  return true;
};

/** What the bar draws for the account at this width, in document order. */
const accountSlot = (pathname: "/jobs" | "/resume", isPro: boolean, width: number): string[] => {
  nav.pathname = pathname;
  const feed = pathname === "/jobs" ? { tabs, mobileTabs: tabs, searchValue: "", onSearchChange: () => {} } : {};
  const { container } = render(<AppTopBar authResolved pageLabel="PAGE" user={user} isPro={isPro} {...feed} />);
  // The phone's brand row and the bar itself; the closed nav drawer has an account block of its own.
  const bar = container.querySelectorAll('[data-testid="app-mobile-brand-row"] *, [data-testid="app-top-bar"] *');
  const items: string[] = [];
  for (const el of Array.from(bar)) {
    const text = el.children.length === 0 ? (el.textContent || "").trim() : "";
    const item =
      text === "F" ? "avatar" : text === "Fixture.reader" ? "name" : text === "Pro" || text === "Free" ? `${text} pill`
        : el.classList.contains("lucide-chevron-down") ? "chevron" : null;
    if (item && shownAt(el, width)) items.push(item);
  }
  cleanup();
  return items;
};

afterEach(cleanup);

describe("the account slot in the app bar", () => {
  for (const [isPro, pill] of [[true, "Pro pill"], [false, "Free pill"]] as const) {
    it(`/jobs at 1280 draws avatar, name, chevron, ${pill}, as /resume does`, () => {
      const expected = ["avatar", "name", "chevron", pill];
      expect(accountSlot("/resume", isPro, 1280)).toEqual(expected);
      expect(accountSlot("/jobs", isPro, 1280)).toEqual(expected);
    });

    it(`at 390 both pages draw the avatar and the ${pill}, with no name`, () => {
      expect(accountSlot("/resume", isPro, 390)).toEqual(["avatar", pill]);
      expect(accountSlot("/jobs", isPro, 390)).toEqual(["avatar", pill]);
    });
  }
});
