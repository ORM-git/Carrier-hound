// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ resend: vi.fn(), signUp: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => null, getValidatedAuthUser: async () => null, getValidReturnUrl: (_s: any, f: any) => f }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { resend: mocks.resend, signUp: mocks.signUp, signInWithOAuth: vi.fn() } }),
}));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());
import Signup from "../page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("signup link-recovery state", () => {
  it("shows an email-only resend (no password) when the callback reports an unusable link; sends only on click", async () => {
    window.history.replaceState(null, "", "/signup?error=x&reason=link_unusable");
    mocks.resend.mockResolvedValue({ data: {}, error: null });
    render(<Signup />);
    const form = await screen.findByTestId("link-recovery-resend");
    expect(mocks.resend).not.toHaveBeenCalled();
    expect(form.querySelector('input[type="password"]')).toBeNull();
    fireEvent.change(screen.getByLabelText("Email for a new verification link"), { target: { value: "fixture@example.test" } });
    fireEvent.submit(form);
    await waitFor(() => expect(mocks.resend).toHaveBeenCalledTimes(1));
    expect(mocks.resend.mock.calls[0][0]).toMatchObject({ type: "signup", email: "fixture@example.test" });
    expect(mocks.signUp).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("auth-email-sent")).toBeTruthy());
  });

  it("rejects an invalid email without sending", async () => {
    window.history.replaceState(null, "", "/signup?reason=link_unusable");
    render(<Signup />);
    const form = await screen.findByTestId("link-recovery-resend");
    fireEvent.change(screen.getByLabelText("Email for a new verification link"), { target: { value: "nope" } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(mocks.resend).not.toHaveBeenCalled();
  });

  it("is absent on a normal signup page", async () => {
    render(<Signup />);
    await waitFor(() => expect(screen.getByText(/Join/)).toBeTruthy());
    expect(screen.queryByTestId("link-recovery-resend")).toBeNull();
  });
});
