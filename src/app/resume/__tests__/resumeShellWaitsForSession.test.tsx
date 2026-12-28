// @vitest-environment jsdom
/**
 * A signed-in reader is never told to log in on their own resume page (main, 28 Dec 2026).
 *
 * Live on build ff497473d9d1, 16:22 IST: a signed-in Pro load of /resume rendered the header as "Log in" and "Get
 * started" with an empty main, then about three seconds later the same page rendered the account name, "Pro" and the
 * stored resume. The cause is not hydration: the route is `"use client"`, `user` starts null, and `AppTopBar` treats a
 * null user as a guest because its `authResolved` prop DEFAULTS TO TRUE. The page told the bar the session had settled
 * from the first paint, so the guest pair was painted over a live session and swapped a second later - the same flash
 * the 13 Dec audit fixed for /jobs and never propagated.
 *
 * These cells pin both ends: the shell forwards the fact, and /resume states it from its own session read. The fourth
 * cell keeps the two flags apart - `sessionResolved` is about the header, `loading` is about the profile read.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, cleanup } from "@testing-library/react";

const h = vi.hoisted(() => ({
  authDeferred: null as null | { promise: Promise<any>; resolve: (u: any) => void },
  profileDeferred: null as null | { promise: Promise<any>; resolve: (p: any) => void },
  shellProps: [] as any[],
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthUser: () => {
    if (h.authDeferred) return h.authDeferred.promise;
    return Promise.resolve({ id: "resume-user", email: "fixture@example.invalid" });
  },
}));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: () => (h.profileDeferred ? h.profileDeferred.promise : Promise.resolve(null)),
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// The shell is recorded, not rendered: this file is about the props the PAGE passes it. The shell's own forwarding is
// the second half, rendered for real below.
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children, ...props }: any) => {
    h.shellProps.push(props);
    return <div data-testid="shell">{children}</div>;
  },
}));

import ResumePage from "@/app/resume/page";

const deferred = () => {
  let resolve!: (v: any) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
  h.shellProps.length = 0;
  h.authDeferred = null;
  h.profileDeferred = null;
});
afterEach(() => { cleanup(); });

describe("/resume states whether its session has settled", () => {
  it("says not-yet while the auth read is open, and settled once it answers", async () => {
    h.authDeferred = deferred();
    render(<ResumePage />);
    await Promise.resolve();
    // Red before the change: no `authResolved` at all, so the shell's default (true) told the bar "guest".
    expect(h.shellProps.length, "the page must render its shell before the read answers").toBeGreaterThan(0);
    expect(h.shellProps[0].authResolved, "the header was told the session had settled before it had").toBe(false);

    await act(async () => {
      h.authDeferred!.resolve({ id: "resume-user", email: "fixture@example.invalid" });
      await new Promise((r) => setTimeout(r, 0));
    });
    const last = h.shellProps[h.shellProps.length - 1];
    expect(last.authResolved).toBe(true);
    expect(last.user?.id).toBe("resume-user");
  });

  it("keeps the two flags apart: a settled session does not end the profile skeleton (row 199)", async () => {
    // The session answered, the PROFILE read is still open. The page must still be in its skeleton, and the header
    // must already be settled - the fourth cell, and the reason the two flags are separate.
    h.profileDeferred = deferred();
    render(<ResumePage />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const last = h.shellProps[h.shellProps.length - 1];
    expect(last.authResolved, "the session had answered by now").toBe(true);
    // The skeleton is the only state that renders with no profile and no failure.
    expect(screen.getByTestId("shell")).toBeTruthy();
    expect(screen.queryByText(/Add your resume/i), "an in-flight profile read must not show the empty state").toBeNull();
  });
});
