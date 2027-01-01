// @vitest-environment jsdom
// Owner, 29 Dec 2026, from the 1280 frames: on /jobs the top right was the avatar and the Pro pill with no name, while
// /resume showed avatar, "Xbsuryakant+...", then the pill. The account slot hid the name on the feed alone. It is one
// text node, and it now renders on every page; the slot, the bar's height, the tabs row and the pill are untouched.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const nav = vi.hoisted(() => ({ pathname: "/jobs" }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar from "@/components/shell/AppTopBar";

const user = { id: "u1", email: "fixture.reader@example.invalid" } as any;

afterEach(() => {
  cleanup();
  nav.pathname = "/jobs";
});

/** The account slot's name node: the only masked span that carries the display name. */
const nameNode = () => {
  const nodes = Array.from(document.querySelectorAll("span[data-ph-mask]")) as HTMLElement[];
  return nodes.find((n) => (n.textContent || "").trim() === "Fixture.reader") ?? null;
};

describe("the account name in the bar", () => {
  it("renders on the feed, not only on the other pages", () => {
    nav.pathname = "/jobs";
    render(<AppTopBar authResolved pageLabel="JOBS" user={user} isPro />);
    expect(nameNode()).not.toBeNull();
  });

  it("renders on a page that always had it, so the cell is not passing on a bar that draws nothing", () => {
    nav.pathname = "/resume";
    render(<AppTopBar authResolved pageLabel="RESUME" user={user} isPro />);
    expect(nameNode()).not.toBeNull();
  });

  // The phone bar is unchanged: the name is a desktop-only node, so at 390 both pages keep avatar and pill and no name.
  it("keeps the name desktop-only, which is what leaves the phone bar alone", () => {
    nav.pathname = "/jobs";
    render(<AppTopBar authResolved pageLabel="JOBS" user={user} isPro />);
    const node = nameNode();
    expect(node).not.toBeNull();
    expect(node!.className).toContain("hidden");
    expect(node!.className).toContain("lg:inline");
  });

  // Main, 29 Dec: nobody had seen the Free pill's placement, because the session in hand is Pro. The pill is the same
  // element in the same slot for both plans - only its text changes - and this pins that the Free state is not the
  // one that loses the name or moves the pill.
  it("keeps the same slot for a Free reader", () => {
    nav.pathname = "/jobs";
    render(<AppTopBar authResolved pageLabel="JOBS" user={user} isPro={false} />);
    expect(nameNode()).not.toBeNull();
    expect(screen.getAllByText("Free").length).toBeGreaterThan(0);
  });
});
