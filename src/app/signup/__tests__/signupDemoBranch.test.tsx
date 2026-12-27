// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => null,
  getValidatedAuthUser: async () => null,
  getValidReturnUrl: (_s: any, f: any) => f,
}));
const authApi = vi.hoisted(() => ({
  signUp: vi.fn(async () => ({
    data: { user: { id: "u-1", identities: [{ id: "i-1" }] }, session: { access_token: "a", refresh_token: "r" } },
    error: null,
  })),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signInWithOAuth: vi.fn(async () => ({ error: null })),
      signUp: authApi.signUp,
      resend: vi.fn(),
      setSession: vi.fn(async () => ({ error: null })),
    },
  }),
}));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());
import Signup from "../page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});

/**
 * Owner, 16 Dec 2026: the signup card offers both choices, and they are a branch.
 *
 *   Sign up     -> the form on this page, then payment. The demo and the category step are never on this path.
 *   View demo   -> the demo's category step, and the demo's Apply brings the reader back here with the job they were
 *                  looking at, so the chain is category -> demo -> signup -> payment -> preferences.
 *
 * Both cases below fail if their half is removed: the first if the control disappears, the second if the sign-up path
 * ever routes through /demo.
 */
describe("the signup card's two choices", () => {
  it("offers View demo, pointing at the demo's category step", async () => {
    render(<Signup />);
    const viewDemo = await screen.findByTestId("signup-view-demo");
    expect(viewDemo.getAttribute("href")).toBe("/demo");
    expect(viewDemo.textContent).toMatch(/view demo/i);
  });

  it("keeps Sign up on this page: a successful signup goes to the callback, never through the demo", async () => {
    render(<Signup />);
    fireEvent.click(await screen.findByTestId("signup-terms-checkbox"));
    fireEvent.change(screen.getByRole("textbox", { name: /^email$/i }), { target: { value: "reader@example.test" } });
    fireEvent.change(screen.getByLabelText(/^password \(8\+ characters\)$/i), { target: { value: "correct-horse-1" } });
    // The page posts to its own signup endpoint, which answers with a session when email confirmation is off.
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ user: { id: "u-1", identities: [{ id: "i-1" }] }, session: { access_token: "a", refresh_token: "r" } }),
    })) as any;
    fireEvent.click(await screen.findByRole("button", { name: /create account/i }));

    // The account is created and the reader continues to the post-auth callback, which is what decides payment vs
    // onboarding. The demo is the OTHER branch: no navigation here may carry /demo.
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    const target = String(router.replace.mock.calls[0][0]);
    expect(target).toContain("/auth/callback");
    expect(target).not.toContain("/demo");
    globalThis.fetch = realFetch;
  });
});
