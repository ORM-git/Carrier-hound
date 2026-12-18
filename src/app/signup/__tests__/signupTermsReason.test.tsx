// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

/**
 * Live walk, 18 Dec 2026, /signup at 390: with the Terms box unticked, "Create account" was disabled and nothing on
 * screen said why. The old hint needed both fields filled before it explained itself, so the state a reader lands in
 * - empty form, unticked box, dead button - said nothing at all.
 */
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => null,
  getValidatedAuthUser: async () => null,
  getValidReturnUrl: (_s: any, f: any) => f,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signInWithOAuth: vi.fn(async () => ({ error: null })),
      signUp: vi.fn(async () => ({ data: { user: null, session: null }, error: null })),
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
});

describe("the reason Create account is disabled", () => {
  it("is on screen on arrival, not only after both fields are filled", () => {
    render(<Signup />);
    const hint = screen.getByTestId("signup-terms-hint");
    expect(hint.textContent).toContain("Terms");
    expect(hint.getBoundingClientRect).toBeTruthy();
  });

  it("is what the disabled button describes, so a screen reader hears it", () => {
    render(<Signup />);
    const button = screen.getByRole("button", { name: /Create account/ });
    expect(button).toBeDisabled();
    expect(button.getAttribute("aria-describedby")).toBe("signup-terms-hint");
  });

  it("goes away, and takes the reason with it, once the box is ticked", () => {
    render(<Signup />);
    fireEvent.click(screen.getByTestId("signup-terms-checkbox"));
    expect(screen.queryByTestId("signup-terms-hint")).toBeNull();
    expect(screen.getByRole("button", { name: /Create account/ }).getAttribute("aria-describedby")).toBeNull();
  });
});
