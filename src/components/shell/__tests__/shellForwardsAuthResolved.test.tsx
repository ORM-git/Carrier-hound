// @vitest-environment jsdom
/**
 * The shell forwards the session's settled-ness to the bar (main, 28 Dec 2026).
 *
 * `AppTopBar` already knows how to render while the session has not settled - neither the guest pair nor an avatar -
 * but the shell did not accept the prop, so every page that goes through it could only say "settled". /resume is the
 * page where that showed: a signed-in reader saw "Log in / Get started" over their own resume for the whole first auth
 * read.
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }), usePathname: () => "/resume" }));

import LoggedInAppShell from "@/components/shell/LoggedInAppShell";

afterEach(() => { cleanup(); });

describe("the shell forwards authResolved", () => {
  it("shows neither the guest pair nor an avatar while the session has not settled", () => {
    render(<LoggedInAppShell pageLabel="RESUME" user={null} authResolved={false}>body</LoggedInAppShell>);
    // Red before the change: the prop was dropped, the bar's default (true) read the null user as a guest.
    expect(screen.queryByText("Log in"), "a signed-in reader was offered a log-in link on their own page").toBeNull();
    expect(screen.queryByText("Get started")).toBeNull();
  });

  it("still shows the guest pair once the session has settled with no user", () => {
    // The guard: a genuinely signed-out reader must keep the guest pair.
    render(<LoggedInAppShell pageLabel="RESUME" user={null} authResolved>body</LoggedInAppShell>);
    expect(screen.getAllByText("Log in").length).toBeGreaterThan(0);
  });
});
