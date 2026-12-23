// @vitest-environment jsdom
// Owner 4 Dec: a failed sign-in offers the sign-up path with the typed email carried over.
// The failure message stays the same for every cause (no account enumeration), so the path is a link, not an automatic redirect.
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ password: vi.fn(), signup: vi.fn(), replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: mocks.push }) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => null, getValidatedAuthUser: async () => null, getValidReturnUrl: (_s: unknown, f: string) => f }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signInWithPassword: mocks.password, signUp: mocks.signup, signInWithOAuth: vi.fn() } }) }));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());
import Login from "../page";
import Signup from "../../signup/page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("sign-in to sign-up hand-off", () => {
  it("failed sign-in shows the same error plus a sign-up link carrying the email, and never navigates by itself", async () => {
    mocks.password.mockResolvedValue({ error: { code: "invalid_credentials" } });
    render(<Login />);
    expect(screen.queryByTestId("auth-signup-hint")).toBeNull();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new.person@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "whatever-pass" } });
    fireEvent.submit(screen.getByLabelText("Email").closest("form")!);
    await waitFor(() => expect(screen.getByTestId("auth-signup-hint")).toBeTruthy());
    expect(screen.getByRole("alert").textContent).toContain("Incorrect email or password");
    const link = screen.getByText("Create an account").closest("a")!;
    expect(link.getAttribute("href")).toBe("/signup?email=new.person%40example.test&next=%2Fjobs");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("sign-up prefills a valid carried email and ignores an invalid one", async () => {
    window.history.replaceState(null, "", "/signup?email=new.person%40example.test");
    render(<Signup />);
    await waitFor(() => expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("new.person@example.test"));
    cleanup();
    window.history.replaceState(null, "", "/signup?email=not-an-email");
    render(<Signup />);
    await new Promise((r) => setTimeout(r, 30));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("");
  });
});
