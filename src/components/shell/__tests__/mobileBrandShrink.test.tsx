// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AppTopBar from "../AppTopBar";

/**
 * Live walk, 18 Dec 2026, /pricing at 390: the guest row (menu, wordmark, Log in, Get started, profile) needs about
 * 430px in a 390px viewport. The wordmark link was shrink-0 inside a min-w-0 group, so it could not give up a pixel
 * and painted over the Log in pill - measured brand link 56-187, Log in 157-220. The brand is the only element that
 * may shrink; the taps keep their 44px.
 */
vi.mock("next/navigation", () => ({ usePathname: () => "/pricing", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));
afterEach(cleanup);

describe("the mobile brand row under pressure", () => {
  it("lets the wordmark shrink instead of overlapping the guest actions", () => {
    render(<AppTopBar authResolved pageLabel="PRICING" user={null} />);
    const brand = screen.getByTestId("app-mobile-brand");
    expect(brand.className).toContain("min-w-0");
    expect(brand.className).not.toContain("shrink-0");
    expect(brand.querySelector("img")!.className).toContain("max-w-full");
  });

  it("keeps the taps at their own size", () => {
    render(<AppTopBar authResolved pageLabel="PRICING" user={null} />);
    expect(screen.getByRole("button", { name: "Open navigation menu" }).className).toContain("shrink-0");
    expect(screen.getByTestId("app-mobile-guest-login").className).toContain("min-h-[44px]");
    expect(screen.getByTestId("app-mobile-guest-signup").className).toContain("min-h-[44px]");
  });

  it("negative control: the old markup would have passed neither check", () => {
    const oldLink = "inline-flex items-center min-h-[44px] shrink-0 rounded-lg";
    expect(oldLink).toContain("shrink-0");
    expect(oldLink).not.toContain("min-w-0");
  });
});
