// @vitest-environment jsdom
// CM mobile item 3: the real /login, /signup and /auth/reset-password form handlers against a spy Supabase SDK.
// MOCK COVERAGE ONLY: proves our handlers, messages and routing. Real GoTrue behaviour (sign-up, verification
// e-mail, reset e-mail, rate limits, Google-only identities) remains an OWNER LIVE CHECK.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const replace = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push }) }));
vi.mock("next/link", () => ({ default: (p: any) => React.createElement("a", { ...p, href: p.href }, p.children) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/analytics/funnel", async () => (await import("@/lib/analytics/__tests__/funnelMock")).funnelMock());

let signedInUser: { id: string } | null = null;
vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return { ...actual, getAuthUser: async () => signedInUser, getValidatedAuthUser: async () => signedInUser };
});
vi.mock("@/lib/auth/onboarding", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/onboarding")>("@/lib/auth/onboarding");
  // Completed vs new onboarding routing after sign-in is decided by /auth/callback (covered in its own tests);
  // here the already-signed-in redirect only needs a deterministic answer.
  return { ...actual, resolvePostAuthDestination: async (_s: unknown, _id: unknown, dest: string) => dest };
});

// Spy SDK: every auth method a page could call. Methods that must never be used throw if called.
const auth = {
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  setSession: vi.fn(async () => ({ data: {}, error: null })),
  resend: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
  getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
  signInWithOAuth: vi.fn(async () => ({ data: {}, error: null })),
  signInWithOtp: vi.fn(),
  linkIdentity: vi.fn(),
  verifyOtp: vi.fn(),
  onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe() {} } } })),
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth }) }));

import LoginPage from "@/app/login/page";
import SignupPage from "@/app/signup/page";
import ResetPasswordPage from "@/app/auth/reset-password/page";

// /api/auth/signup is simulated here: it refuses without termsAccepted, otherwise relays the (mocked) SDK signUp answer in the route's JSON shape.
const fetchMock = vi.fn(async (url: unknown, init?: { body?: string }) => {
  if (String(url) === "/api/auth/signup") {
    const body = JSON.parse(init?.body ?? "{}");
    if (body.termsAccepted !== true) return new Response(JSON.stringify({ error: { code: "terms_not_accepted", status: 400 } }), { status: 400 });
    const r = await auth.signUp({ email: body.email, password: body.password, options: { emailRedirectTo: body.emailRedirectTo } });
    if (r?.error) return new Response(JSON.stringify({ error: r.error }), { status: r.error.status ?? 400 });
    return new Response(JSON.stringify({ user: r?.data?.user ?? null, session: r?.data?.session ?? null }), { status: 200 });
  }
  return new Response("{}", { status: 200 });
});
const err = (code: string, status = 400, message = code) => ({ data: { user: null, session: null }, error: { code, status, message } });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

async function mount(el: React.ReactElement, url: string) {
  window.history.replaceState(null, "", url);
  render(el);
  await act(async () => {});
}
const typeInto = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });
const submit = (testid: string) => fireEvent.click(screen.getByTestId(testid).querySelector('button[type="submit"]')!);
// The box starts ticked (owner, 7 Dec): tick() makes sure it is ticked, untick() clears it.
const termsBox = () => screen.getByTestId("signup-terms-checkbox") as HTMLInputElement;
const tick = () => { if (!termsBox().checked) fireEvent.click(termsBox()); };
const untick = () => { if (termsBox().checked) fireEvent.click(termsBox()); };
const banner = () => screen.queryByTestId("auth-error-banner")?.textContent?.trim() ?? null;
const forbiddenCalls = () => [auth.signInWithOtp, auth.linkIdentity, auth.verifyOtp].map((f) => f.mock.calls.length).reduce((a, b) => a + b, 0);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  signedInUser = null;
  for (const f of Object.values(auth)) (f as any).mockClear?.();
  auth.getSession.mockImplementation(async () => ({ data: { session: null }, error: null }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  replace.mockReset();
  push.mockReset();
  fetchMock.mockClear();
});

describe("/login password sign-in", () => {
  it("valid password: one SDK call with the trimmed email, then the shared callback with the safe returnTo", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: { session: { access_token: "x" } }, error: null });
    await mount(<LoginPage />, "/login?returnTo=%2Fjobs%2Fsaved");
    typeInto("login-email", "  user@example.test ");
    typeInto("login-password", "correct-horse");
    submit("login-auth-card");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/auth/callback?returnTo=%2Fjobs%2Fsaved"));
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "user@example.test", password: "correct-horse" });
    // Telemetry goes to our own endpoint only, and never carries the password.
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe("/api/auth/security-event");
    expect(String(init.body)).not.toContain("correct-horse");
    expect(forbiddenCalls()).toBe(0);
  });

  it("unsafe returnTo falls back to /jobs", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: { session: {} }, error: null });
    await mount(<LoginPage />, "/login?returnTo=https%3A%2F%2Fevil.example%2Fsteal");
    typeInto("login-email", "user@example.test");
    typeInto("login-password", "pw-123456");
    submit("login-auth-card");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/auth/callback?returnTo=%2Fjobs"));
  });

  it.each([
    ["invalid password", err("invalid_credentials", 400, "Invalid login credentials"), "Incorrect email or password. If you joined with Google, use the Google button to sign in."],
    // A Google-only identity has no password: GoTrue answers exactly like a wrong password, so we cannot and do not reveal it.
    ["Google-only identity", err("invalid_credentials", 400, "Invalid login credentials"), "Incorrect email or password. If you joined with Google, use the Google button to sign in."],
    // Owner, 18 Dec: the existence check can now say "does not exist", but only when the server answers a definite
    // no. Here it answers nothing ({}), so the generic message stands - that is the fail-closed path, asserted.
    ["unknown e-mail, existence check silent", err("user_not_found", 400, "Invalid login credentials"), "Incorrect email or password. If you joined with Google, use the Google button to sign in."],
    ["unverified e-mail", err("email_not_confirmed", 400, "Email not confirmed"), "Please verify your email first. Check your inbox for the verification link."],
    ["rate limited", err("over_request_rate_limit", 429, "rate limit"), "Too many attempts. Please wait a few minutes and try again."],
    ["e-mail provider disabled", err("email_provider_disabled", 400), "Email sign-in is not available right now. Please continue with Google."],
  ])("%s: stays on /login with a clear message, no reset/link/OTP side effects", async (_n, response, message) => {
    auth.signInWithPassword.mockResolvedValue(response);
    await mount(<LoginPage />, "/login");
    typeInto("login-email", "user@example.test");
    typeInto("login-password", "some-password");
    submit("login-auth-card");
    await waitFor(() => expect(banner()).toBe(message));
    expect(replace).not.toHaveBeenCalled();
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(forbiddenCalls()).toBe(0);
    // Editing a field clears the error so the next attempt starts clean.
    typeInto("login-password", "another-password");
    expect(banner()).toBeNull();
  });

  it("a definite 'no account' answer says so, and the create-account link carries the typed address", async () => {
    auth.signInWithPassword.mockResolvedValue(err("invalid_credentials", 400, "Invalid login credentials"));
    const withAnswer = vi.fn(async (url: unknown) => {
      if (String(url) === "/api/auth/account-exists") return new Response(JSON.stringify({ exists: false }), { status: 200 });
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", withAnswer);
    await mount(<LoginPage />, "/login");
    typeInto("login-email", "no-such-reader@example.test");
    typeInto("login-password", "some-password");
    submit("login-auth-card");
    await waitFor(() => expect(banner()).toBe("Your account does not exist."));
    // The way forward is the point of the message: one link, to signup, carrying the address they typed.
    const hint = screen.getByTestId("auth-signup-hint");
    const link = hint.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("/signup?email=no-such-reader%40example.test&next=%2Fjobs");
    expect(replace).not.toHaveBeenCalled();
    // Asked once, after the failed attempt, and never before it.
    expect(withAnswer.mock.calls.filter((c) => String(c[0]) === "/api/auth/account-exists")).toHaveLength(1);
  });

  it("network failure shows the generic message and re-enables the button", async () => {
    auth.signInWithPassword.mockRejectedValue(new TypeError("Failed to fetch"));
    await mount(<LoginPage />, "/login");
    typeInto("login-email", "user@example.test");
    typeInto("login-password", "pw-123456");
    submit("login-auth-card");
    await waitFor(() => expect(banner()).toMatch(/Incorrect email or password/));
    expect((screen.getByTestId("login-auth-card").querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it("pending: button locks with 'Signing in…' and a double submit sends one request", async () => {
    const d = deferred<any>();
    auth.signInWithPassword.mockReturnValue(d.promise);
    await mount(<LoginPage />, "/login");
    typeInto("login-email", "user@example.test");
    typeInto("login-password", "pw-123456");
    submit("login-auth-card");
    const btn = screen.getByTestId("login-auth-card").querySelector('button[type="submit"]') as HTMLButtonElement;
    await waitFor(() => expect(btn.textContent).toBe("Signing in…"));
    expect(btn.disabled).toBe(true);
    submit("login-auth-card");
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve(err("invalid_credentials")));
  });

  it("empty or malformed input is rejected before any SDK call", async () => {
    await mount(<LoginPage />, "/login");
    typeInto("login-email", "not-an-email");
    typeInto("login-password", "pw");
    submit("login-auth-card");
    expect(banner()).toBe("Please enter a valid email address.");
    typeInto("login-email", "user@example.test");
    typeInto("login-password", "");
    submit("login-auth-card");
    expect(banner()).toBe("Please enter your password.");
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("is a password form, not OTP relabelled: a password field and 'Sign in', no code field", async () => {
    await mount(<LoginPage />, "/login");
    expect((document.getElementById("login-password") as HTMLInputElement).type).toBe("password");
    expect(screen.getByTestId("login-auth-card").textContent).not.toMatch(/one-time|magic link|verification code|OTP/i);
  });

  it("forgot password: neutral confirmation (no account enumeration), reset link via the callback, rate limit message", async () => {
    auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: null });
    await mount(<LoginPage />, "/login");
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(document.getElementById("login-password")).toBeNull();
    typeInto("login-email", "maybe@example.test");
    submit("login-auth-card");
    await waitFor(() => expect(screen.getByTestId("auth-email-sent").textContent).toContain("If an account exists for maybe@example.test"));
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("maybe@example.test", {
      redirectTo: expect.stringMatching(/\/auth\/callback\?returnTo=%2Fauth%2Freset-password$/),
    });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();

    // Resend is rate-limited by GoTrue: the message says so and stays in the sent state.
    cleanup();
    auth.resetPasswordForEmail.mockResolvedValueOnce(err("over_email_send_rate_limit", 429));
    await mount(<LoginPage />, "/login");
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    typeInto("login-email", "maybe@example.test");
    submit("login-auth-card");
    await waitFor(() => expect(banner()).toBe("Too many attempts. Please wait a few minutes and try again."));
  });

  it("an error passed back by /auth/callback is shown as text (escaped), not markup", async () => {
    await mount(<LoginPage />, "/login?error=%3Cb%3Ebold%3C%2Fb%3E%20expired");
    expect(banner()).toBe("<b>bold</b> expired");
    expect(screen.getByTestId("auth-error-banner").querySelector("b")).toBeNull();
  });
});

describe("/signup password sign-up", () => {
  it("terms checkbox is required: button disabled and nothing is sent until it is ticked", async () => {
    await mount(<SignupPage />, "/signup");
    typeInto("signup-email", "new@example.test");
    typeInto("signup-password", "long-enough-pw");
    const btn = screen.getByTestId("signup-auth-card").querySelector('button[type="submit"]') as HTMLButtonElement;
    const box = screen.getByTestId("signup-terms-checkbox") as HTMLInputElement;
    // The box starts unticked: owner, 6 Dec, "the 'I have read...' Terms box must be checked before signup".
    // A box that arrives ticked records no affirmative action, which is the same defect as the client posting
    // termsAccepted: true regardless - one layer up.
    expect(box.checked).toBe(false);
    expect(btn.disabled).toBe(true);
    fireEvent.submit(btn.closest("form")!);
    expect(banner()).toBe("Please tick the box to confirm you have read the Terms & Conditions and Privacy Policy.");
    expect(fetchMock).not.toHaveBeenCalledWith("/api/auth/signup", expect.anything());
    expect(auth.signUp).not.toHaveBeenCalled();
    tick();
    expect(btn.disabled).toBe(false);
  });

  it("Google signup also needs the box ticked first", async () => {
    await mount(<SignupPage />, "/signup");
    untick();
    fireEvent.click(screen.getByRole("button", { name: /Sign up with Google/ }));
    expect(banner()).toMatch(/Please tick the box/);
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
    tick();
    fireEvent.click(screen.getByRole("button", { name: /Sign up with Google/ }));
    await waitFor(() => expect(auth.signInWithOAuth).toHaveBeenCalled());
  });

  it("short password is rejected client-side with no SDK call", async () => {
    await mount(<SignupPage />, "/signup");
    typeInto("signup-email", "new@example.test");
    typeInto("signup-password", "short");
    tick();
    submit("signup-auth-card");
    expect(banner()).toBe("Use at least 8 characters for your password.");
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("verification required: check-your-inbox, password cleared, resend uses the signup type; no auto sign-in", async () => {
    auth.signUp.mockResolvedValue({ data: { user: { id: "u1" }, session: null }, error: null });
    auth.resend.mockResolvedValue({ data: {}, error: null });
    await mount(<SignupPage />, "/signup?next=%2Fjobs%2Fsaved");
    typeInto("signup-email", "new@example.test");
    typeInto("signup-password", "long-enough-pw");
    tick();
    submit("signup-auth-card");
    await waitFor(() => expect(screen.getByTestId("auth-email-sent")).toBeTruthy());
    expect(auth.signUp).toHaveBeenCalledWith({
      email: "new@example.test",
      password: "long-enough-pw",
      options: { emailRedirectTo: expect.stringMatching(/\/auth\/callback\?returnTo=%2Fjobs%2Fsaved$/) },
    });
    expect(replace).not.toHaveBeenCalled();
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(forbiddenCalls()).toBe(0);
  });

  it("existing Google-only account (obfuscated empty identities): real error, never a fake inbox screen", async () => {
    // GoTrue's privacy response for an already-registered address: a user object with an EMPTY
    // identities array, no error, no session, and no verification email. Live bug 5 Dec: this used
    // to show "Check your inbox" with nothing created and nothing sent.
    auth.signUp.mockResolvedValue({ data: { user: { id: "obfuscated", identities: [] }, session: null }, error: null });
    await mount(<SignupPage />, "/signup");
    typeInto("signup-email", "google-only@example.test");
    typeInto("signup-password", "long-enough-pw");
    tick();
    submit("signup-auth-card");
    await waitFor(() => expect(banner()).toBe("We couldn't create an account with this email. If you already have one, sign in instead."));
    expect(screen.queryByTestId("auth-email-sent")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it("no error but no user and no session: never a fake success", async () => {
    auth.signUp.mockResolvedValue({ data: { user: null, session: null }, error: null });
    await mount(<SignupPage />, "/signup");
    typeInto("signup-email", "new@example.test");
    typeInto("signup-password", "long-enough-pw");
    tick();
    submit("signup-auth-card");
    await waitFor(() => expect(banner()).toBe("Something went wrong. Please try again."));
    expect(screen.queryByTestId("auth-email-sent")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it("confirmation off (session returned): one navigation through the shared callback (new account -> onboarding there)", async () => {
    auth.signUp.mockResolvedValue({ data: { user: { id: "u1" }, session: { access_token: "x" } }, error: null });
    await mount(<SignupPage />, "/signup");
    typeInto("signup-email", "new@example.test");
    typeInto("signup-password", "long-enough-pw");
    tick();
    submit("signup-auth-card");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/auth/callback?returnTo=%2Fonboarding"));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["existing account (privacy)", err("user_already_exists"), "We couldn't create an account with this email. If you already have one, sign in instead."],
    ["weak password (server policy)", err("weak_password"), "Choose a stronger password (at least 8 characters, not a common one)."],
    ["rate limited", err("over_email_send_rate_limit", 429), "Too many attempts. Please wait a few minutes and try again."],
    ["signups disabled", err("signup_disabled"), "Email sign-in is not available right now. Please continue with Google."],
  ])("%s", async (_n, response, message) => {
    auth.signUp.mockResolvedValue(response);
    await mount(<SignupPage />, "/signup");
    typeInto("signup-email", "new@example.test");
    typeInto("signup-password", "long-enough-pw");
    tick();
    submit("signup-auth-card");
    await waitFor(() => expect(banner()).toBe(message));
    expect(screen.queryByTestId("auth-email-sent")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    ["/signup?next=%2Fprofile", "/profile"],
    ["/signup?next=https%3A%2F%2Fevil.example", "/onboarding"],
  ])("an already signed-in visitor at %s is sent on once, to %s", async (url, target) => {
    signedInUser = { id: "u-done" };
    await mount(<SignupPage />, url);
    await waitFor(() => expect(replace).toHaveBeenCalled());
    await act(async () => {});
    expect(replace.mock.calls).toEqual([[target]]);
  });
});

describe("/auth/reset-password", () => {
  it("expired or missing recovery session: no form, a way back to sign in, no update call", async () => {
    await mount(<ResetPasswordPage />, "/auth/reset-password");
    await waitFor(() => expect(screen.getByText(/invalid or has expired/)).toBeTruthy());
    expect(document.getElementById("reset-password")).toBeNull();
    expect(screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href")).toBe("/login");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("valid recovery session: validates length, saves once, then the shared callback to /jobs", async () => {
    auth.getSession.mockImplementation(async () => ({ data: { session: { access_token: "recovery" } }, error: null }) as any);
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    await mount(<ResetPasswordPage />, "/auth/reset-password");
    await waitFor(() => expect(document.getElementById("reset-password")).toBeTruthy());
    typeInto("reset-password", "short");
    fireEvent.click(screen.getByRole("button", { name: /Save password/ }));
    expect(screen.getByRole("alert").textContent).toContain("at least 8 characters");
    expect(auth.updateUser).not.toHaveBeenCalled();
    typeInto("reset-password", "a-new-long-password");
    fireEvent.click(screen.getByRole("button", { name: /Save password/ }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/auth/callback?returnTo=%2Fjobs"));
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "a-new-long-password" });
  });

  it.each([
    ["same password", err("same_password"), "Your new password must be different from your current one."],
    ["session expired mid-way", err("session_expired", 401), "Could not update your password. Your reset link may have expired, so please request a new one."],
  ])("update error: %s", async (_n, response, message) => {
    auth.getSession.mockImplementation(async () => ({ data: { session: { access_token: "recovery" } }, error: null }) as any);
    auth.updateUser.mockResolvedValue(response);
    await mount(<ResetPasswordPage />, "/auth/reset-password");
    await waitFor(() => expect(document.getElementById("reset-password")).toBeTruthy());
    typeInto("reset-password", "a-new-long-password");
    fireEvent.click(screen.getByRole("button", { name: /Save password/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(message));
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("owner item 3: no e-mail sign-in link on /login or /signup", () => {
  it.each([
    ["login", () => <LoginPage />, "/login", "login-auth-card", "Sign in", "Sign in with Google"],
    ["signup", () => <SignupPage />, "/signup", "signup-auth-card", "Create account", "Sign up with Google"],
  ])("%s offers only Google and email + password (no Apple, no link sign-in)", async (_n, el, url, card, submitLabel, googleLabel) => {
    await mount(el(), url);
    const root = screen.getByTestId(card);
    expect(root.textContent).not.toMatch(/sign-in link|magic link|email me a link|one-time code/i);
    const buttons = Array.from(root.querySelectorAll("button")).map((b) => (b.getAttribute("aria-label") || b.textContent || "").trim());
    expect(buttons).toContain(googleLabel);
    expect(buttons).toContain(submitLabel);
    expect(root.querySelector('input[type="email"]')).toBeTruthy();
    expect(root.querySelector('input[type="password"]')).toBeTruthy();
    for (const b of buttons) expect(b).not.toMatch(/link/i);
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });
});

// Owner, 15 Dec: the sign-up interstitial existed only to offer the guest demo ("View demo" or "Sign up"), and the
// guest demo is gone - the demo runs after sign-up, onboarding and the resume upload. So "Sign up now" is one
// navigation to the form, and there is no second dialog to stack, unmount or close.
describe("owner item 6: Sign up now goes straight to the form", () => {
  it("navigates to /signup and leaves the login card in place", async () => {
    await mount(<LoginPage />, "/login");
    expect(screen.getByTestId("login-auth-card")).toBeTruthy();

    fireEvent.click(screen.getByTestId("login-signup-link"));
    await act(async () => {});

    // Whatever returnTo resolves to, the destination is the sign-up form and nothing else.
    expect(push.mock.calls.some((call) => String(call[0]).startsWith("/signup"))).toBe(true);
    expect(screen.getByTestId("login-auth-card")).toBeTruthy();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(screen.queryByTestId("signup-interstitial")).toBeNull();
  });

  it("carries the reader's returnTo into the form", async () => {
    await mount(<LoginPage />, "/login?returnTo=%2Fjobs%2Fsaved");
    fireEvent.click(screen.getByTestId("login-signup-link"));
    await act(async () => {});
    expect(push).toHaveBeenCalledWith(`/signup?next=${encodeURIComponent("/jobs/saved")}`);
  });
});
