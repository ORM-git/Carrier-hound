// @vitest-environment jsdom
// Owner, 16 Dec: the signup step *start* only ever reached the internal Supabase funnel, never PostHog.
// These pin that both entry points (email/password form and the Google button) now capture signup_started
// in PostHog too, and that the Supabase funnel call each one already made is still made.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ph = vi.hoisted(() => ({ capture: vi.fn() }));
const funnel = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => null,
  getValidatedAuthUser: async () => null,
  getValidReturnUrl: (_s: unknown, fallback: unknown) => fallback,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signUp: vi.fn(),
      resend: vi.fn(),
      signInWithOAuth: vi.fn(async () => ({ error: null })),
    },
  }),
}));
vi.mock("@/lib/analytics/posthog", async (orig) => ({
  ...(await orig<typeof import("@/lib/analytics/posthog")>()),
  phCapture: ph.capture,
}));
vi.mock("@/lib/analytics/funnel", async () => ({
  ...(await import("@/lib/analytics/__tests__/funnelMock")).funnelMock(),
  trackFunnelEvent: (...args: unknown[]) => funnel.track(...args),
}));

import Signup from "../page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function openWithTermsTicked() {
  render(<Signup />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "reader@example.test" } });
  fireEvent.change(screen.getByPlaceholderText("Password (8+ characters)"), {
    target: { value: "long-enough-pw" },
  });
  fireEvent.click(await screen.findByTestId("signup-terms-checkbox"));
}

describe("signup_started reaches PostHog as well as the internal funnel", () => {
  it("email/password submit captures signup_started and keeps the funnel event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(JSON.stringify({ user: null, session: null }), { status: 200 })
      )
    );
    await openWithTermsTicked();
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() =>
      expect(ph.capture).toHaveBeenCalledWith("signup_started", { method: "email" })
    );
    expect(funnel.track).toHaveBeenCalledWith("signup_started", { path: "/signup" });
  });

  it("the Google button captures signup_started and keeps the funnel event", async () => {
    await openWithTermsTicked();
    fireEvent.click(screen.getByText("Sign up with Google"));
    await waitFor(() =>
      expect(ph.capture).toHaveBeenCalledWith("signup_started", { method: "google" })
    );
    expect(funnel.track).toHaveBeenCalledWith("signup_started", {
      path: "/signup",
      metadata: { method: "google" },
    });
  });
});
