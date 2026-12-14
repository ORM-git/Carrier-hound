// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { TERMS_ACK_STORAGE_KEY, TERMS_VERSION } from "@/lib/auth/terms";

const oauth = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => null, getValidatedAuthUser: async () => null, getValidReturnUrl: (_s: any, f: any) => f }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signInWithOAuth: oauth, signUp: vi.fn(), resend: vi.fn() } }) }));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());
import Signup from "../page";

afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); vi.unstubAllGlobals(); });

describe("signup Google button and the Terms acknowledgement", () => {
  it("the box starts unticked and Create account stays disabled until it is ticked", async () => {
    render(<Signup />);
    const box = (await screen.findByTestId("signup-terms-checkbox")) as HTMLInputElement;
    expect(box.checked).toBe(false);
    const create = screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(box);
    expect(create.disabled).toBe(false);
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
    expect(create.disabled).toBe(true);
    fireEvent.click(create);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
