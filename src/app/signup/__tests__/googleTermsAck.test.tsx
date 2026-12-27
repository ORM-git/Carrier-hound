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
    // The banner is the refusal; the terms hint is also an alert once it shows, so name the one being asserted.
    await waitFor(() => expect(screen.getByTestId("auth-error-banner")).toBeTruthy());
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

// The button keeps the rule it has always had (submit disabled until the box is ticked, pinned by
// scripts/test-auth-presentation.ts). What was missing is the reason: a disabled button says nothing, so the same
// sentence the handler already uses is shown next to the checkbox as soon as the tick is the only thing missing.
describe("the reason the button cannot be pressed yet", () => {
  /* Owner, 18 Dec 2026 (live walk at 390): the button was disabled with nothing on screen saying why. The old rule
     here - say nothing until both fields are filled - left the state a reader actually lands in unexplained.
     Owner, 21 Dec 2026: not on a pristine arrival either, because a guest from the demo read the sentence as an error
     they had caused. So it is shown from the first engagement, on an otherwise empty form. */
  it("states the reason once the reader engages, on an empty form, because the button is disabled there too", async () => {
    render(<Signup />);
    await screen.findByTestId("signup-terms-checkbox");
    expect(screen.queryByTestId("signup-terms-hint")).toBeNull();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "r" } });
    const hint = screen.getByTestId("signup-terms-hint");
    expect(hint.textContent).toContain("Please tick the box");
    expect(screen.getByRole("button", { name: /create account/i }).getAttribute("aria-describedby")).toBe("signup-terms-hint");
  });

  it("appears once the form is filled and the box is still unticked, and goes when it is ticked", async () => {
    render(<Signup />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "reader@example.test" } });
    fireEvent.change(screen.getByPlaceholderText("Password (8+ characters)"), { target: { value: "long-enough-pw" } });
    const hint = await screen.findByTestId("signup-terms-hint");
    expect(hint.textContent).toContain("Please tick the box to confirm you have read the Terms & Conditions");
    // The rule is untouched: the button is still disabled while the box is unticked.
    expect((screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("signup-terms-checkbox"));
    await waitFor(() => expect(screen.queryByTestId("signup-terms-hint")).toBeNull());
    expect((screen.getByRole("button", { name: /create account/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not depend on the fields being filled", async () => {
    render(<Signup />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "reader@example.test" } });
    // One field in: still the same reason, and still on screen.
    expect(await screen.findByTestId("signup-terms-hint")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Password (8+ characters)"), { target: { value: "long-enough-pw" } });
    expect(screen.getByTestId("signup-terms-hint")).toBeTruthy();
  });
});
