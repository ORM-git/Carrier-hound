// @vitest-environment jsdom
// The demo card's Apply button sends a reader to /signup?next=/jobs?id=<job>. For a signed-in reader the middleware
// rewrites that destination to /start?next=/jobs?id=<job>, and /start is where the job is lost: its completed-onboarding
// branch navigates to a hardcoded "/jobs", so the id never reaches the feed and the reader lands on the bare list.
// A validated destination is already in hand on this page (`returnTo`); these cases hold that it is what travels.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const account = vi.hoisted(() => ({ token: "token" as string | null }));
const status = vi.hoisted(() => ({ onboardingCompleted: true, deletionPending: false }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: nav.replace, push: nav.push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: account.token ? { access_token: account.token } : null } }) } }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({
  AUTH_READ_TIMEOUT_MS: 5000,
  getProAccessStatus: async () => ({ isPro: false }),
}));
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: vi.fn() }));

import StartPage from "@/app/start/page";

beforeEach(() => {
  account.token = "token";
  status.onboardingCompleted = true;
  nav.replace.mockReset();
  globalThis.fetch = (async () => ({
    ok: true, status: 200, json: async () => ({ ...status }),
  })) as unknown as typeof fetch;
});
afterEach(cleanup);

describe("/start keeps the destination the reader was going to", () => {
  it("sends a finished account to the job it was heading for, not to a bare /jobs", async () => {
    window.history.replaceState(null, "", "/start?next=%2Fjobs%3Fid%3Dabc");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalled());
    const calls = nav.replace.mock.calls.map((c: any[]) => String(c[0]));
    expect(calls).toContain("/jobs?id=abc");
    expect(calls).not.toContain("/jobs");
  });

  it("still sends a finished account with no destination to the feed", async () => {
    window.history.replaceState(null, "", "/start");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/jobs"));
  });
});
