// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

/**
 * Live walk, 18 Dec 2026, /signup at 390: with the Terms box unticked, "Create account" was disabled and nothing on
 * screen said why. The old hint needed both fields filled before it explained itself, so the state a reader lands in
 * - empty form, unticked box, dead button - said nothing at all.
 *
 * Live, 21 Dec 2026: showing it always meant a guest arriving from the demo met a red "Please tick the box" on a
 * pristine form, reading as an error they had already caused. Owner's call that night: nothing on arrival, the same
 * sentence from the first engagement - a keystroke in either field, a submit attempt, or a tick and then an untick.
 * The button rule is untouched, and so are the sentence, its colour and its place.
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
  it("is on screen at first engagement, not only after both fields are filled", () => {
    render(<Signup />);
    // Nothing has been touched, so nothing is explained yet: a guest arriving from the demo sees a clean form.
    expect(screen.queryByTestId("signup-terms-hint")).toBeNull();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "r" } });
    const hint = screen.getByTestId("signup-terms-hint");
    expect(hint.textContent).toContain("Terms");
    expect(hint.getBoundingClientRect).toBeTruthy();
  });

  it("is not on a pristine form, and is announced as an error rather than a status when it does appear", () => {
    render(<Signup />);
    expect(screen.queryByTestId("signup-terms-hint")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Password (8+ characters)"), { target: { value: "l" } });
    const hint = screen.getByTestId("signup-terms-hint");
    expect(hint.getAttribute("role")).toBe("alert");
  });

  it("is what the disabled button describes once it is shown, so a screen reader hears it", () => {
    render(<Signup />);
    const button = screen.getByRole("button", { name: /Create account/ });
    expect(button).toBeDisabled();
    // The button is disabled from the start, but it only describes itself by the hint while the hint is there.
    expect(button.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "r" } });
    expect(screen.getByRole("button", { name: /Create account/ }).getAttribute("aria-describedby")).toBe("signup-terms-hint");
  });

  it("comes back when the box is ticked and then unticked", () => {
    render(<Signup />);
    const box = screen.getByTestId("signup-terms-checkbox");
    fireEvent.click(box);
    expect(screen.queryByTestId("signup-terms-hint")).toBeNull();
    fireEvent.click(box);
    expect(screen.getByTestId("signup-terms-hint").textContent).toContain("Terms");
  });

  it("goes away, and takes the reason with it, once the box is ticked", () => {
    render(<Signup />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "r" } });
    expect(screen.getByTestId("signup-terms-hint")).toBeTruthy();
    fireEvent.click(screen.getByTestId("signup-terms-checkbox"));
    expect(screen.queryByTestId("signup-terms-hint")).toBeNull();
    expect(screen.getByRole("button", { name: /Create account/ }).getAttribute("aria-describedby")).toBeNull();
  });
});
