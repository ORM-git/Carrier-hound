// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { TERMS_ACK_STORAGE_KEY, TERMS_VERSION } from "@/lib/auth/terms";

const oauth = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => null, getValidReturnUrl: (_s: any, f: any) => f }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signInWithOAuth: oauth, signUp: vi.fn(), resend: vi.fn() } }) }));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());
import Signup from "../page";

afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); vi.unstubAllGlobals(); });

describe("signup Google button and the Terms acknowledgement", () => {
  // The box starts unticked. The button is NOT disabled for it (main, 15 Dec): a disabled button fires no submit, so
  // the sentence handleEmailSubmit sets for an unticked box could never be read. The tap reaches the handler and the
  // handler says what is missing.
  it("the box starts unticked, and tapping Create account says the box must be ticked", async () => {
    render(<Signup />);
    const box = (await screen.findByTestId("signup-terms-checkbox")) as HTMLInputElement;
    expect(box.checked).toBe(false);
    const create = screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    const banner = await screen.findByTestId("auth-error-banner");
    expect(banner.textContent).toContain("Please tick the box to confirm you have read the Terms & Conditions");
  });
  it("without the box ticked: no redirect and no acknowledgement stored", async () => {
    render(<Signup />);
    await screen.findByTestId("signup-terms-checkbox");
    fireEvent.click(await screen.findByText("Sign up with Google"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(oauth).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(TERMS_ACK_STORAGE_KEY)).toBeNull();
  });
  it("with the box ticked: the acknowledgement is stored before the Google redirect starts", async () => {
    render(<Signup />);
    fireEvent.click(await screen.findByTestId("signup-terms-checkbox"));
    fireEvent.click(screen.getByText("Sign up with Google"));
    await waitFor(() => expect(oauth).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(TERMS_ACK_STORAGE_KEY)).toBe(TERMS_VERSION);
  });
});

// The checkbox used to be read and then thrown away: the POST always said termsAccepted: true, so the
// server-side consent gate could never refuse. The posted value now follows the box in both directions.
describe("the consent the server receives follows the checkbox", () => {
  const fill = async () => {
    render(<Signup />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "reader@example.test" } });
    fireEvent.change(screen.getByPlaceholderText("Password (8+ characters)"), { target: { value: "long-enough-pw" } });
  };

  it("posts termsAccepted: true only after the box is ticked", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ user: null, session: null }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await fill();
    fireEvent.click(screen.getByTestId("signup-terms-checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(String((fetchMock.mock.calls[0] as any)[1]?.body ?? "{}"));
    expect(body.termsAccepted).toBe(true);
  });

  it("never posts at all while the box is unticked", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await fill();
    const create = screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement;
    // Enabled on purpose: the tap has to reach the guard that refuses it, and say why.
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    expect(await screen.findByTestId("auth-error-banner")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
