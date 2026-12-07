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
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn() }));
import Signup from "../page";

afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); });

describe("signup Google button and the Terms acknowledgement", () => {
  it("the box starts ticked (owner, 7 Dec)", async () => {
    render(<Signup />);
    expect(((await screen.findByTestId("signup-terms-checkbox")) as HTMLInputElement).checked).toBe(true);
  });
  it("unticking disables Create account again", async () => {
    render(<Signup />);
    const box = await screen.findByTestId("signup-terms-checkbox");
    const create = screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    fireEvent.click(box);
    expect(create.disabled).toBe(true);
  });
  it("without the box ticked: no redirect and no acknowledgement stored", async () => {
    render(<Signup />);
    fireEvent.click(await screen.findByTestId("signup-terms-checkbox"));
    fireEvent.click(await screen.findByText("Sign up with Google"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(oauth).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(TERMS_ACK_STORAGE_KEY)).toBeNull();
  });
  it("with the box ticked (default): the acknowledgement is stored before the Google redirect starts", async () => {
    render(<Signup />);
    await screen.findByTestId("signup-terms-checkbox");
    fireEvent.click(screen.getByText("Sign up with Google"));
    await waitFor(() => expect(oauth).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem(TERMS_ACK_STORAGE_KEY)).toBe(TERMS_VERSION);
  });
});
