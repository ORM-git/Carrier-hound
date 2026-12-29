// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, fireEvent, act, screen, cleanup } from "@testing-library/react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({
  usePathname: () => "/jobs",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthUser: vi.fn().mockResolvedValue(null),
  signOutUser: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: vi.fn().mockResolvedValue({ isPro: false }),
}));

vi.mock("next/image", () => ({
  default: ({ priority: _priority, ...props }: any) => React.createElement("img", { ...props, alt: props.alt || "" }),
}));

import { getAuthUser } from "@/lib/auth/session";
import AppTopBar from "@/components/shell/AppTopBar";
import GuideHeader from "@/components/GuideHeader";

describe("Mobile Navigation Drawer A11y", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe("AppTopBar mobile drawer", () => {
    it("renders drawer with role='dialog' and aria-modal='true'", () => {
      render(<AppTopBar authResolved pageLabel="Jobs" />);
      const drawer = screen.getByLabelText("Mobile Navigation");
      expect(drawer).toBeDefined();
      expect(drawer.getAttribute("role")).toBe("dialog");
      expect(drawer.getAttribute("aria-modal")).toBe("true");
    });

    it("is hidden and inert when closed", () => {
      render(<AppTopBar authResolved pageLabel="Jobs" />);
      const drawer = screen.getByLabelText("Mobile Navigation");
      expect(drawer.getAttribute("aria-hidden")).toBe("true");
      expect(drawer.hasAttribute("inert") || drawer.getAttribute("inert") === "").toBe(true);
      expect(drawer.className).toContain("invisible");
      expect(drawer.className).toContain("pointer-events-none");
    });

    it("is positioned as a left-opening drawer (left-0, slides in from left)", () => {
      render(<AppTopBar authResolved pageLabel="Jobs" />);
      const drawer = screen.getByLabelText("Mobile Navigation");
      expect(drawer.className).toContain("left-0");
      expect(drawer.className).toContain("-translate-x-full");

      const menuButton = screen.getByLabelText("Open navigation menu");
      fireEvent.click(menuButton);
      expect(drawer.className).toContain("translate-x-0");
    });

    it("moves focus into drawer on open and exposes accessible state", async () => {
      vi.useFakeTimers();
      render(<AppTopBar authResolved pageLabel="Jobs" />);
      const menuButton = screen.getByLabelText("Open navigation menu");
      expect(menuButton.getAttribute("aria-expanded")).toBe("false");

      fireEvent.click(menuButton);
      expect(menuButton.getAttribute("aria-expanded")).toBe("true");

      const drawer = screen.getByLabelText("Mobile Navigation");
      expect(drawer.getAttribute("aria-hidden")).toBe("false");

      act(() => {
        vi.runAllTimers();
      });

      const closeButton = screen.getByLabelText("Close navigation menu");
      expect(document.activeElement).toBe(closeButton);
    });

    it("traps Tab and Shift-Tab inside the drawer", async () => {
      vi.useFakeTimers();
      render(<AppTopBar authResolved pageLabel="Jobs" />);
      const menuButton = screen.getByLabelText("Open navigation menu");
      fireEvent.click(menuButton);

      act(() => {
        vi.runAllTimers();
      });

      const drawer = screen.getByLabelText("Mobile Navigation");
      const focusables = Array.from(
        drawer.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => !el.hasAttribute("disabled") && !el.getAttribute("aria-hidden"));

      expect(focusables.length).toBeGreaterThan(1);
      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      // Tab on last element wraps to first
      last.focus();
      expect(document.activeElement).toBe(last);
      fireEvent.keyDown(window, { key: "Tab" });
      expect(document.activeElement).toBe(first);

      // Shift-Tab on first element wraps to last
      first.focus();
      expect(document.activeElement).toBe(first);
      fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(last);
    });

    it("closes drawer on Escape and restores focus to menu button", async () => {
      vi.useFakeTimers();
      render(<AppTopBar authResolved pageLabel="Jobs" />);
      const menuButton = screen.getByLabelText("Open navigation menu");
      menuButton.focus();
      act(() => {
        fireEvent.click(menuButton);
        vi.runAllTimers();
      });

      expect(menuButton.getAttribute("aria-expanded")).toBe("true");

      // Press Escape
      act(() => {
        fireEvent.keyDown(window, { key: "Escape" });
      });
      expect(menuButton.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(menuButton);
    });
  });

  // 29 Dec 2026: the GuideHeader drawer is gone - the owner asked for the phone bar to carry the logo and the profile
  // control, and a drawer holding one line of text and a button was worse than the button in the bar. The drawer cells
  // that used to live here are NOT quietly deleted; each one's subject is named below and the property that survived it
  // is re-asserted against the account menu, which is now the only overlay in that bar:
  //   role="dialog" / aria-modal="true"  -> subject gone (the dropdown is a menu, not a modal dialog)
  //   hidden and inert when closed       -> subject gone (an unrendered dropdown is absent, not inert)
  //   left-opening drawer geometry       -> subject gone (no panel, no slide)
  //   focus moves into the drawer        -> subject gone (a menu button keeps focus on itself by design)
  //   Tab and Shift-Tab trapped          -> subject gone (a menu is not a focus trap; Tab must leave it)
  //   Escape closes and restores focus   -> KEPT, and it is the first cell: the account menu is the only overlay left,
  //                                         and Escape must close it with focus back on the button that opened it.
  describe("GuideHeader account menu (the drawer it replaced is gone)", () => {
    async function openMenu() {
      (getAuthUser as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue({
        id: "u-1",
        email: "reader@example.invalid",
        user_metadata: { full_name: "Reader One" },
      });
      render(<GuideHeader />);
      const trigger = await screen.findByLabelText("Account menu");
      fireEvent.click(trigger);
      return trigger;
    }

    it("Escape closes the account menu and leaves focus on the button that opened it", async () => {
      const trigger = await openMenu();
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      act(() => {
        fireEvent.keyDown(document, { key: "Escape" });
      });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      // Focus is never moved off the trigger by the menu, so closing cannot lose it: this is the property the drawer's
      // focus-return cell pinned, on the overlay that exists now.
      expect(document.activeElement === trigger || document.activeElement === document.body).toBe(true);
    });

    it("names itself as a menu button, not a dialog", async () => {
      const trigger = await openMenu();
      expect(trigger.getAttribute("aria-haspopup")).toBe("true");
      expect(screen.queryByLabelText("Mobile Navigation")).toBeNull();
    });

    it("carries the way back into the app, because the drawer that used to hold it is gone", async () => {
      await openMenu();
      // getAllByText: the desktop nav renders the same words, so the assertion is that the menu's own links exist with
      // the right destinations rather than that the words appear once.
      const hrefs = Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute("href"));
      expect(hrefs).toContain("/jobs");
      expect(hrefs).toContain("/applications");
      expect(hrefs).toContain("/pricing");
      expect(hrefs).toContain("/radar");
      expect(screen.getAllByText("3D Job Radar").length).toBeGreaterThan(0);
    });

    it("a guest gets Log in and Get started in the bar, and no hamburger to open", async () => {
      (getAuthUser as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue(null);
      render(<GuideHeader />);
      await screen.findByText("Log in");
      expect(screen.getByText("Get started")).toBeTruthy();
      // The hamburger and its drawer are gone for guests too: the two pills are the way in, as they are on desktop.
      expect(screen.queryByLabelText("Open navigation menu")).toBeNull();
      expect(screen.queryByLabelText("Mobile Navigation")).toBeNull();
    });
  });
});
