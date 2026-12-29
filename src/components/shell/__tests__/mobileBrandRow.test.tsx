// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AppTopBar from "../AppTopBar";

let path = "/jobs";
vi.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));
afterEach(() => { cleanup(); path = "/jobs"; });

const user = { id: "u1", email: "a@b.test", user_metadata: {} } as any;

describe("shared mobile brand row", () => {
  it.each(["JOBS", "TRACKER", "SETTINGS", "PROFILE", "RESUME", "RADAR", "PRICING"])("%s: wordmark home link left, own-profile link right, one of each", (label) => {
    render(<AppTopBar authResolved pageLabel={label} user={user} />);
    const row = screen.getByTestId("app-mobile-brand-row");
    expect(row.className).toContain("md:hidden");
    const brand = screen.getByTestId("app-mobile-brand");
    expect(brand.getAttribute("href")).toBe("/");
    expect(brand.querySelector("img")).toBeTruthy(); // wordmark logo image
    const profile = screen.getByRole("link", { name: "Open my profile" });
    expect(profile.getAttribute("href")).toBe("/profile");
    expect(profile.textContent).toBe("A"); // signed-in: avatar initial, not the person icon
    expect(row.firstElementChild?.contains(brand)).toBe(true);
    expect(row.lastElementChild?.contains(profile)).toBe(true);
    expect(screen.getAllByTestId("app-mobile-brand")).toHaveLength(1);
  });
  it("jobs tabs keep their row and the brand row sits before the sticky bar, which keeps h-14", () => {
    const t = (id: string, label: string, active = false) => ({ id, label, active, onClick: () => {} });
    render(<AppTopBar authResolved pageLabel="JOBS" user={user} mobileTabs={[t("recommended", "For You", true), t("saved", "Saved"), t("applied", "Applied")]} />);
    const row = screen.getByTestId("app-mobile-brand-row");
    const bar = screen.getByTestId("app-top-bar");
    expect(row.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.className).toContain("sticky top-0");
    // 29 Dec 2026: the header keeps its 56px content box and grows by the notch inset, so the class is a calc now.
    // The property this guards is "the bar is 3.5rem tall plus the safe-area inset", not "the class says h-14".
    expect(bar.className).toMatch(/h-\[calc\(3\.5rem_\+_env\(safe-area-inset-top\)\)\]/);
    expect(screen.getByRole("button", { name: "For You" })).toBeTruthy();
  });
  it("guests get the same profile link (the profile page sends them to login and back)", () => {
    render(<AppTopBar authResolved pageLabel="JOBS" user={null} />);
    const link = screen.getByRole("link", { name: "Open my profile" });
    expect(link.getAttribute("href")).toBe("/profile");
    expect(link.querySelector("svg")).toBeTruthy();
  });
  it("guests get Log in and Get started in the brand row, including on /jobs where the bar hides them", () => {
    const t = (id: string, label: string, active = false) => ({ id, label, active, onClick: () => {} });
    render(<AppTopBar authResolved pageLabel="JOBS" user={null} mobileTabs={[t("recommended", "For You", true), t("saved", "Saved"), t("applied", "Applied")]} />);
    const row = screen.getByTestId("app-mobile-brand-row");
    const login = screen.getByTestId("app-mobile-guest-login");
    const signup = screen.getByTestId("app-mobile-guest-signup");
    expect(row.contains(login)).toBe(true);
    expect(row.contains(signup)).toBe(true);
    expect(login.getAttribute("href")).toBe("/login");
    expect(signup.getAttribute("href")).toBe("/signup?next=%2Fjobs");
  });
  it("a signed-in reader sees no guest actions in the brand row", () => {
    render(<AppTopBar authResolved pageLabel="JOBS" user={user} />);
    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByTestId("app-mobile-guest-signup")).toBeNull();
  });
  it("non-jobs pages: hamburger sits in the top row and the second row is hidden on mobile; /jobs keeps its row", () => {
    path = "/pricing";
    render(<AppTopBar authResolved pageLabel="PRICING" user={user} />);
    expect(screen.getByTestId("app-top-bar").className).toContain("max-md:hidden");
    expect(screen.getByTestId("app-mobile-brand-row").contains(screen.getByTestId("app-mobile-menu-button"))).toBe(true);
    expect(screen.getAllByRole("button", { name: "Open navigation menu" })).toHaveLength(1);
    cleanup();
    path = "/jobs";
    render(<AppTopBar authResolved pageLabel="JOBS" user={user} />);
    expect(screen.getByTestId("app-top-bar").className).not.toContain("max-md:hidden");
    expect(screen.getByTestId("app-top-bar").querySelector('[aria-label="Open navigation menu"]')).toBeTruthy();
  });
  it("on the profile page the icon is marked current and still points at /profile (no redirect loop)", () => {
    path = "/profile";
    render(<AppTopBar authResolved pageLabel="PROFILE" user={user} />);
    const link = screen.getByRole("link", { name: "Open my profile" });
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.getAttribute("href")).toBe("/profile");
  });
  it("existing bar controls are untouched: search toggle, avatar menu and hidden-below-sm cluster stay in the bar", () => {
    render(<AppTopBar authResolved pageLabel="TRACKER" user={user} onSearchChange={() => {}} />);
    const bar = screen.getByTestId("app-top-bar");
    expect(bar.querySelector('[aria-label="Toggle search input"]')).toBeTruthy();
    expect(bar.querySelector('[aria-label="User avatar menu"]')).toBeTruthy(); // desktop avatar menu
    expect(screen.getByRole("heading", { name: "TRACKER" }).className).toContain("sr-only md:not-sr-only");
  });
});
