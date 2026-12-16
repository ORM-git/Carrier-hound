// @vitest-environment jsdom
// Owner, 16 Dec 2026: after the demo, a reader goes straight to signup - the Sign up / View demo choice on /start is
// only for someone who has not been through the demo.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: nav.replace, push: nav.push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));

import StartPage from "@/app/start/page";

// The project compiles JSX with the classic runtime in tests, so React must stay in scope.
void React;
import { DEMO_SEEN_KEY } from "@/lib/demo/demoFunnel";

const PRICING_HREF = "/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs";

beforeEach(() => {
  nav.replace.mockClear();
  nav.push.mockClear();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/start?next=%2Fjobs");
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ onboardingCompleted: false }) })) as unknown as typeof fetch;
});

afterEach(cleanup);

describe("the sign-in branch after the demo", () => {
  it("continues a reader who has been through the demo straight to signup, with no View demo offered", async () => {
    window.localStorage.setItem(DEMO_SEEN_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(PRICING_HREF));
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(screen.queryByTestId("start-signup")).toBeNull();
  });

  it("still offers both options to a reader who has never seen the demo, and both work", async () => {
    render(<StartPage />);
    const signup = await screen.findByTestId("start-signup");
    const demo = await screen.findByTestId("start-demo");
    fireEvent.click(signup);
    expect(nav.push).toHaveBeenCalledWith(PRICING_HREF);
    fireEvent.click(demo);
    expect(nav.push).toHaveBeenCalledWith("/demo");
  });
});
