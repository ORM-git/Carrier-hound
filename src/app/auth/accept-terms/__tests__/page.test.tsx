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
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: m.session } }), signOut: m.signOut } }),
}));
vi.mock("@/lib/auth/termsGate", () => ({ postTermsAcceptance: m.post }));
vi.mock("@/lib/auth/onboarding", () => ({
  onboardingRedirectFor: (n: string) => `/onboarding?next=${n}`,
  resolvePostAuthDestination: async (_s: any, _u: any, d: string) => d,
}));
import AcceptTermsPage from "../page";

const NEW = { id: "u1", created_at: "2026-12-07T03:00:00Z", user_metadata: {} };
beforeEach(() => { m.session = { access_token: "tok", user: NEW }; });
afterEach(() => { cleanup(); vi.clearAllMocks(); window.history.replaceState(null, "", "/"); });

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
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith("/jobs"));
    expect(screen.queryByTestId("accept-terms-card")?.querySelector("input")).toBeNull();
  });
  it("a new account finds the box already ticked and can continue straight away (owner: 'One last step should be preticked')", async () => {
    window.history.replaceState(null, "", "/auth/accept-terms?returnTo=%2Fjobs");
    render(<AcceptTermsPage />);
    const box = (await screen.findByTestId("accept-terms-checkbox")) as HTMLInputElement;
    const go = screen.getByTestId("accept-terms-continue") as HTMLButtonElement;
    expect(box.checked).toBe(true);
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(m.post).toHaveBeenCalledWith("tok"));
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith("/jobs"));
    expect(m.signOut).not.toHaveBeenCalled();
  });
  it("unticking the pre-ticked box still blocks Continue", async () => {
    window.history.replaceState(null, "", "/auth/accept-terms?returnTo=%2Fjobs");
    render(<AcceptTermsPage />);
    const box = await screen.findByTestId("accept-terms-checkbox");
    const go = screen.getByTestId("accept-terms-continue") as HTMLButtonElement;
    fireEvent.click(box);
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(go.disabled).toBe(true);
    fireEvent.click(go);
    expect(m.post).not.toHaveBeenCalled();
  });
  it("a failed save shows an error and does not continue", async () => {
    m.post.mockResolvedValueOnce(false);
    render(<AcceptTermsPage />);
    fireEvent.click(await screen.findByTestId("accept-terms-continue"));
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
});
