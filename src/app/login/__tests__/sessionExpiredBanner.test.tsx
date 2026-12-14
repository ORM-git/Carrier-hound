// @vitest-environment jsdom
// Owner report 13 Dec: a session destroyed underneath the reader (a second tab lost a refresh-token race and the SDK
// wiped the shared session) landed them on a bare login form. The form now says the session ended, and keeps returnTo.
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: mocks.push }) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => null,
  getValidatedAuthUser: async () => null,
  getValidReturnUrl: (raw: string | null, fallback: string) => raw || fallback,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signInWithPassword: vi.fn(), signUp: vi.fn(), signInWithOAuth: vi.fn() } }),
}));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());
import Login from "../page";
import { noteSignedOut } from "@/lib/auth/sessionLoss";

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("a session that ended on its own", () => {
  it("says the session ended rather than showing a bare form", async () => {
    noteSignedOut();
    window.history.replaceState(null, "", "/login?returnTo=%2Fprofile");
    render(<Login />);
    await waitFor(() => expect(screen.getByTestId("auth-error-banner").textContent).toContain("Your session ended unexpectedly"));
    expect(window.sessionStorage.getItem("careermonke_session_lost")).toBeNull();
  });

  it("a sign-out the reader chose shows no such message", async () => {
    window.history.replaceState(null, "", "/login");
    render(<Login />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("auth-error-banner")).toBeNull();
  });

  it("an error from the URL wins over the session message, and the marker is still consumed", async () => {
    noteSignedOut();
    window.history.replaceState(null, "", "/login?error=Could%20not%20complete%20sign-in");
    render(<Login />);
    await waitFor(() => expect(screen.getByTestId("auth-error-banner").textContent).toContain("Could not complete sign-in"));
    // The marker must not survive this visit: it would otherwise surface later as "your session ended" for a sign-out
    // that may have been the reader's own, days earlier.
    expect(window.sessionStorage.getItem("careermonke_session_lost")).toBeNull();
    cleanup();
    window.history.replaceState(null, "", "/login");
    render(<Login />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("auth-error-banner")).toBeNull();
  });
});
