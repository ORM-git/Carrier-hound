// @vitest-environment jsdom
// Owner, 16 Dec 2026: the sign-in branch offers BOTH options to a reader whose signup is unfinished - "Sign up" and
// "View demo", each opening what it names.
//
// Owner, 17 Dec 2026: that rule was being overridden here by a "this browser has ever opened the demo" redirect, so a
// returning reader who had looked at the demo days ago never saw the choice at all - the reader the rule is about.
// The choice now stays for every door arrival. The one reader who has already answered it, someone who just finished
// signup at /auth/callback, is continued to payment by a one-shot marker the callback leaves and this page consumes on
// its first render, whatever it then decides.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const billing = vi.hoisted(() => ({ isPro: false }));
const account = vi.hoisted(() => ({ token: "token" as string | null }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: nav.replace, push: nav.push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: account.token ? { access_token: account.token } : null } }),
    },
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: billing.isPro }) }));

import StartPage from "@/app/start/page";

// The project compiles JSX with the classic runtime in tests, so React must stay in scope.
void React;
import { DEMO_SEEN_KEY } from "@/lib/demo/demoFunnel";
import { JUST_SIGNED_UP_KEY } from "@/lib/auth/justSignedUp";

const PRICING_HREF = "/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs";
const ONBOARDING_HREF = "/onboarding?next=%2Fjobs";

beforeEach(() => {
  nav.replace.mockClear();
  nav.push.mockClear();
  billing.isPro = false;
  account.token = "token";
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/start?next=%2Fjobs");
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ onboardingCompleted: false }) })) as unknown as typeof fetch;
});

afterEach(cleanup);

describe("the sign-in branch after the demo", () => {
  it("keeps the choice for a reader who has been through the demo, and each option opens what it names", async () => {
    // The browser that opened the demo last week: the demo flag is set, and this reader has answered nothing yet.
    window.localStorage.setItem(DEMO_SEEN_KEY, "1");
    render(<StartPage />);
    const signup = await screen.findByTestId("start-signup");
    const demo = await screen.findByTestId("start-demo");
    // The resolution has run by now (both buttons are up); it must not have sent them anywhere on its own.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(nav.replace).not.toHaveBeenCalled();
    fireEvent.click(signup);
    expect(nav.push).toHaveBeenCalledWith(PRICING_HREF);
    fireEvent.click(demo);
    expect(nav.push).toHaveBeenCalledWith("/demo");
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

  it("continues a reader who just finished signup at the callback, and consumes the marker", async () => {
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(PRICING_HREF));
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(window.sessionStorage.getItem(JUST_SIGNED_UP_KEY)).toBeNull();
    // Owner, 17 Dec 2026: once this page has decided where the reader goes, it must keep the shell up until the
    // destination paints. Returning nothing here was a blank screen for the length of that navigation.
    expect(screen.getByTestId("app-load-screen")).toBeTruthy();
  });

  it("shows the neutral load screen while the status read is in flight, never the chooser copy", async () => {
    // Owner, 17 Dec 2026: the chooser copy - "Your signup is not finished yet" - used to paint during the status read,
    // so a reader whose signup IS finished read a sentence that was false about them. The checking phase must show a
    // shell that asserts nothing, and the chooser must only exist for a reader who is actually being asked.
    let release: (value: unknown) => void = () => {};
    globalThis.fetch = (async () => await new Promise((resolve) => { release = resolve; })) as unknown as typeof fetch;
    render(<StartPage />);
    expect(await screen.findByTestId("app-load-screen")).toBeTruthy();
    expect(screen.queryByTestId("start-signup")).toBeNull();
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(document.body.textContent).not.toContain("Your signup is not finished yet");
    release({ ok: true, status: 200, json: async () => ({ onboardingCompleted: false }) });
    expect(await screen.findByTestId("start-signup")).toBeTruthy();
  });

  it("still sends a reader with no session to the login door, carrying where they were going", async () => {
    account.token = null;
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/login?returnTo=%2Fjobs"));
  });

  it("still sends an account with a deletion pending to the privacy settings, not to the chooser", async () => {
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ deletionPending: true }) })) as unknown as typeof fetch;
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/settings?tab=privacy&state=deletion_pending"));
  });

  it("still sends a reader who has finished onboarding straight to where they were going", async () => {
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ onboardingCompleted: true }) })) as unknown as typeof fetch;
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/jobs"));
  });

  it("consumes the marker even when the account turns out to be paid, so a later door arrival still chooses", async () => {
    billing.isPro = true;
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(ONBOARDING_HREF));
    expect(window.sessionStorage.getItem(JUST_SIGNED_UP_KEY)).toBeNull();
  });
});
