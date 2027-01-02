// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const m = vi.hoisted(() => ({
  replace: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  session: null as any,
  post: vi.fn(async () => true),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: m.replace, push: vi.fn() }) }));
/**
 * The gate's exit is a terminal one: the reader has accepted and has nothing left to do, so it leaves by replacing the
 * document. m.replace still covers the page's own session redirects.
 */
const mHard = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@/lib/navigation/hardNavigate", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return { ...real, hardNavigate: (url: string) => mHard.navigate(url) };
});
/* The gate must not mount the app header: this sentinel is what the page would render if it ever did again. */
vi.mock("@/components/GuideHeader", () => ({ default: () => <header data-testid="app-header" /> }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: m.session } }), signOut: m.signOut } }),
}));
vi.mock("@/lib/auth/termsGate", () => ({ postTermsAcceptance: m.post }));
vi.mock("@/lib/auth/onboarding", () => ({
  onboardingRedirectFor: (n: string) => `/onboarding?next=${n}`,
  resolvePostAuthDestination: async (_s: any, _u: any, d: string) => d,
}));
import { noteSignedOut } from "@/lib/auth/sessionLoss";
import AcceptTermsPage from "../page";

const NEW = { id: "u1", created_at: "2026-12-07T03:00:00Z", user_metadata: {} };
beforeEach(() => { m.session = { access_token: "tok", user: NEW }; });
afterEach(() => { cleanup(); vi.clearAllMocks(); window.sessionStorage.clear(); window.history.replaceState(null, "", "/"); });

describe("/auth/accept-terms", () => {
  it("no session: back to login", async () => {
    m.session = null;
    render(<AcceptTermsPage />);
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith(expect.stringContaining("/login")));
  });
  it("a returning user (old account) is sent straight on", async () => {
    m.session = { access_token: "tok", user: { ...NEW, created_at: "2026-11-01T00:00:00Z" } };
    window.history.replaceState(null, "", "/auth/accept-terms?returnTo=%2Fjobs");
    render(<AcceptTermsPage />);
    await waitFor(() => expect(mHard.navigate).toHaveBeenCalledWith("/jobs"));
    expect(screen.queryByTestId("accept-terms-card")?.querySelector("input")).toBeNull();
  });
  it("a new account sees the checkbox; Continue stays disabled until it is ticked, then records and continues", async () => {
    window.history.replaceState(null, "", "/auth/accept-terms?returnTo=%2Fjobs");
    render(<AcceptTermsPage />);
    const box = await screen.findByTestId("accept-terms-checkbox");
    expect(screen.queryByTestId("app-header")).toBeNull();
    const go = screen.getByTestId("accept-terms-continue") as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(box);
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(m.post).toHaveBeenCalledWith("tok"));
    await waitFor(() => expect(mHard.navigate).toHaveBeenCalledWith("/jobs"));
    expect(m.signOut).not.toHaveBeenCalled();
  });
  it("a failed save shows an error and does not continue", async () => {
    m.post.mockResolvedValueOnce(false);
    render(<AcceptTermsPage />);
    fireEvent.click(await screen.findByTestId("accept-terms-checkbox"));
    fireEvent.click(screen.getByTestId("accept-terms-continue"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(m.replace).not.toHaveBeenCalled();
  });
  it("Decline signs out and goes to login (the account row is not touched)", async () => {
    render(<AcceptTermsPage />);
    fireEvent.click(await screen.findByTestId("accept-terms-decline"));
    await waitFor(() => expect(m.signOut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith("/login"));
    expect(m.post).not.toHaveBeenCalled();
  });
  it("Decline is the reader's own sign-out, so the sign-in page has no lost session to report", async () => {
    render(<AcceptTermsPage />);
    fireEvent.click(await screen.findByTestId("accept-terms-decline"));
    await waitFor(() => expect(m.signOut).toHaveBeenCalledTimes(1));
    // Our own sign-out announces itself before the session ends; without that flag the SIGNED_OUT listener calls it a loss.
    expect(window.sessionStorage.getItem("careermonke_signout_intentional")).toBe("1");
    noteSignedOut();
    expect(window.sessionStorage.getItem("careermonke_session_lost")).toBeNull();
  });
});
