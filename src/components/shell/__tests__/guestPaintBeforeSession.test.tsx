// @vitest-environment jsdom
// A signed-in reader must never be shown the guest state while their session is still being read.
//
// Audit, 13 Dec, fresh tab signed in as Pro: at 2.1s the header rendered "Log in / Get started" and the sidebar
// rendered "No filters applied" while the session existed, and both swapped once it landed. A null user before the
// session settles means "not known yet", not "guest".
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import AppTopBar from "../AppTopBar";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
// `getAuthUser` never answers in the page cell below: that is the state the defect lives in, a session read still in
// flight while the page has already painted.
const pendingAuth = vi.hoisted(() => vi.fn(() => new Promise<null>(() => {})));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn(), getAuthUser: pendingAuth }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: vi.fn(async () => ({ isPro: false, isDefinitive: true })) }));
vi.mock("@/components/radar/RadarErrorBoundary", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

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

  it("a page whose session read has not answered paints neither the guest pair nor an avatar", async () => {
    // The card this cell belongs to made `authResolved` required on the shell, so a page has to say where its session
    // read answers. /radar starts in "checking": the page has painted and the session has not answered, which is the
    // exact state that told a signed-in reader they were logged out on 13 Dec.
    //
    // Both absences are asserted. Either one alone would pass on a page that painted nothing at all, which is the
    // wrong way to fix this and the thing the next cell guards.
    const { default: RadarPage } = await import("@/app/radar/page");
    render(<RadarPage />);
    expect(pendingAuth).toHaveBeenCalled();
    expect(screen.queryByText("Log in")).toBeNull();
    expect(screen.queryByText("Get started")).toBeNull();
    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByTestId("app-mobile-guest-signup")).toBeNull();
    // Not "something rendered": the page's own waiting state is on screen, so the absences above are absences of the
    // guest pair on a page that did paint.
    expect(screen.getByText(/Checking radar access/)).toBeTruthy();
  });

  it("a page whose session read has answered still paints the guest pair", async () => {
    // The guard against fixing the cell above by making every page paint nothing.
    pendingAuth.mockResolvedValueOnce(null);
    const { default: RadarPage } = await import("@/app/radar/page");
    render(<RadarPage />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.getAllByText("Log in").length).toBeGreaterThan(0);
  });

  it("a resolved session renders the account, not the guest pair", () => {
    render(<AppTopBar pageLabel="JOBS" user={{ id: "u1", email: "u1@example.com" } as any} authResolved />);
    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByTestId("app-avatar-pending")).toBeNull();
  });
});
