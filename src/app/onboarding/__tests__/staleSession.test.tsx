// @vitest-environment jsdom
/**
 * Row 417: a stale local session on /onboarding. The session on this device reads as valid and the auth server refuses it, so
 * this runs the real session read and the real Supabase client, and only the network is a stand-in.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://ref.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
});
const leave = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: leave }));
vi.mock("next/navigation", () => {
  const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams("next=/jobs") };
});
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({ default: () => <div>step one</div> }));
vi.mock("@/components/onboarding/OnboardingStep2", () => ({ default: () => <div>step two</div> }));

const SIGN_IN = "/login?returnTo=%2Fonboarding%3Fnext%3D%252Fjobs";
const USER = { id: "11111111-1111-4111-8111-111111111111", email: "u@example.invalid", aud: "authenticated", user_metadata: {}, app_metadata: {} };
// The version header is what makes the client read `code`, as the real auth server sends it.
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "x-supabase-api-version": "2024-01-01" } });

/** Opens the page with a session on this device; `auth` answers the auth server's calls and `rows` the table reads. */
async function open(expiresIn: number, auth: (path: string) => Promise<Response>, rows: () => Response) {
  const expires_at = Math.floor(Date.now() / 1000) + expiresIn;
  const session = { access_token: "stale.access.token", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at, user: USER };
  document.cookie = `sb-ref-auth-token=${encodeURIComponent(JSON.stringify(session))}; path=/`;
  vi.stubGlobal("fetch", vi.fn(async (input: any) => {
    const path = new URL(String(input?.url ?? input), "https://site.invalid").pathname;
    return path.startsWith("/auth/v1/") ? auth(path) : rows();
  }));
  vi.resetModules();
  const { default: Page } = await import("@/app/onboarding/page");
  const { default: SessionLossWatcher } = await import("@/components/auth/SessionLossWatcher"); // the root layout mounts it
  render(<><SessionLossWatcher /><Page /></>);
}
const refused = async () => json(403, { code: "session_not_found", message: "Session from session_id claim in JWT does not exist" });

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(() => { leave.mockReset(); window.sessionStorage.clear(); window.localStorage.clear(); });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = "sb-ref-auth-token=; path=/; max-age=0";
});

describe("/onboarding with a stale local session", () => {
  it.each([
    ["the table reads are refused too", () => json(401, { code: "PGRST301", message: "JWT expired" })],
    ["the table reads still answer", () => json(200, [])],
  ])("the server refuses a session that this device still holds: sign-in, and never the questions (%s)", async (_, rows) => {
    await open(3600, refused, rows);
    await waitFor(() => expect(leave).toHaveBeenCalledWith(SIGN_IN));
    await settle();
    expect(screen.queryByText("step one")).toBeNull();
    expect(leave).toHaveBeenCalledTimes(1);
    // What makes the sign-in page say "Your session ended unexpectedly" (see login/__tests__/sessionExpiredBanner).
    expect(window.sessionStorage.getItem("careermonke_session_lost")).toBe("1");
  });

  it("the server refuses it again after that trip: the screen with the way on, and no second trip", async () => {
    window.sessionStorage.setItem("cm_onb_signin_sent", "1");
    await open(3600, refused, () => json(200, []));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("We couldn't check your account");
    expect(screen.queryByTestId("onboarding-load-screen")).toBeNull();
    expect(leave).not.toHaveBeenCalled();
  });

  it("an expired session whose refresh is refused goes to sign-in", async () => {
    await open(-60, async () => json(400, { code: "refresh_token_not_found", message: "Invalid Refresh Token" }), () => json(401, {}));
    await waitFor(() => expect(leave).toHaveBeenCalledWith(SIGN_IN));
  });

  it.each([
    ["accepts the session", async () => json(200, USER)],
    ["has an error of its own", async () => json(500, {})],
    ["cannot be reached", async () => { throw new TypeError("Failed to fetch"); }],
    ["never answers", () => new Promise<Response>(() => {})],
  ])("a signed-in reader still gets the first step when the auth server %s", async (_, auth) => {
    await open(3600, auth, () => json(200, []));
    await screen.findByText("step one");
    await settle();
    expect(leave).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
