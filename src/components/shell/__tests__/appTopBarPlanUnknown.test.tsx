// @vitest-environment jsdom
// Owner report 11 Dec: his header read "Upgrade to Pro" and "free" while he believed the account was Pro. The bar
// used to treat a plan it did not know as Free, so an unanswered or timed-out billing read printed a plan. It now
// shows no plan at all until the answer is definitive, and no upgrade CTA on a plan it has not read.
// Restore the `isPro = false` default in AppTopBar and the unknown-plan tests go red.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/resume",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar from "@/components/shell/AppTopBar";

const user = { id: "u1", email: "fixture@example.invalid" } as any;

afterEach(cleanup);

describe("the plan pill on a plan the bar has not read", () => {
  it("says nothing about the plan when it is unknown", () => {
    render(<AppTopBar authResolved pageLabel="RESUME" user={user} />);

    expect(screen.queryByText("Free")).toBeNull();
    expect(screen.queryByText("Pro")).toBeNull();
    expect(screen.queryByLabelText("Upgrade to Pro")).toBeNull();
  });

  it("still says Free and offers the upgrade when the answer is a definitive Free", () => {
    render(<AppTopBar authResolved pageLabel="RESUME" user={user} isPro={false} />);

    expect(screen.getAllByText("Free").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Upgrade to Pro")).toBeTruthy();
  });

  it("says Pro and offers no upgrade when the answer is a definitive Pro", () => {
    render(<AppTopBar authResolved pageLabel="RESUME" user={user} isPro />);

    expect(screen.getAllByText("Pro").length).toBeGreaterThan(0);
    expect(screen.queryByText("Free")).toBeNull();
    expect(screen.queryByLabelText("Upgrade to Pro")).toBeNull();
  });
});
