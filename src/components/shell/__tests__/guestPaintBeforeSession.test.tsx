// @vitest-environment jsdom
// A signed-in reader must never be shown the guest state while their session is still being read.
//
// Audit, 13 Dec, fresh tab signed in as Pro: at 2.1s the header rendered "Log in / Get started" and the sidebar
// rendered "No filters applied" while the session existed, and both swapped once it landed. A null user before the
// session settles means "not known yet", not "guest".
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import AppTopBar from "../AppTopBar";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

afterEach(() => { cleanup(); });

describe("the top bar does not paint a guest over an unresolved session", () => {
  it("unresolved session: no guest pair, no guest avatar", () => {
    render(<AppTopBar pageLabel="JOBS" user={null} authResolved={false} />);
    expect(screen.queryByText("Log in")).toBeNull();
    expect(screen.queryByText("Get started")).toBeNull();
    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByTestId("app-mobile-guest-signup")).toBeNull();
  });

  it("a settled guest still gets the pair", () => {
    render(<AppTopBar pageLabel="JOBS" user={null} authResolved />);
    expect(screen.getAllByText("Log in").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Get started").length).toBeGreaterThan(0);
  });

  it("a resolved session renders the account, not the guest pair", () => {
    render(<AppTopBar pageLabel="JOBS" user={{ id: "u1", email: "u1@example.com" } as any} authResolved />);
    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByTestId("app-avatar-pending")).toBeNull();
  });
});
