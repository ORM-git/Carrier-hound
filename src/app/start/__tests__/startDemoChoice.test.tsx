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
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
vi.mock("@/lib/billing/subscription", () => ({
  AUTH_READ_TIMEOUT_MS: 5000,
  getProAccessStatus: async () => ({ isPro: billing.isPro }),
}));

import StartPage from "@/app/start/page";

// The project compiles JSX with the classic runtime in tests, so React must stay in scope.
void React;
import { DEMO_SEEN_KEY } from "@/lib/demo/demoFunnel";
import { JUST_SIGNED_UP_KEY } from "@/lib/auth/justSignedUp";

const PRICING_HREF = "/pricing?next=%2Fonboarding%3Fnext%3D%252Fsettings";
// The path a brand-new signup takes when their destination is Jobs. Pinned separately because the Jobs bypass must
// never swallow it: that is the conversion path, not a popup.
const PRICING_HREF_FOR_JOBS = "/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs";
const ONBOARDING_HREF = "/onboarding?next=%2Fsettings";

beforeEach(() => {
  nav.replace.mockClear();
  nav.push.mockClear();
  billing.isPro = false;
  account.token = "token";
  window.localStorage.clear();
  window.sessionStorage.clear();
  // A destination that is NOT the Jobs path: the chooser is what these cases are about, and Jobs no longer shows it.
  window.history.replaceState({}, "", "/start?next=%2Fsettings");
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

  it("does not nest the destination when it is already an onboarding path", async () => {
    // Owner, 19 Dec 2026, live walk: Sign up on the chooser produced
    // /pricing?next=%2Fonboarding%3Fnext%3D%252Fonboarding%253Fnext%253D%25252Fjobs - each pass through the funnel
    // appended another onboarding level. The reader's destination here already carries the step, so the button must
    // carry it on rather than wrap it again.
    window.history.replaceState({}, "", "/start?next=%2Fonboarding%3Fnext%3D%252Fjobs");
    render(<StartPage />);
    const signup = await screen.findByTestId("start-signup");
    fireEvent.click(signup);
    expect(nav.push).toHaveBeenCalledWith("/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs");
  });

  it("keeps the chooser when the check has settled, instead of replacing it with the deadline card", async () => {
    // Owner, 19 Dec 2026, live walk on a brand-new account: the chooser appeared, and about fifteen seconds later the
    // deadline card replaced it - "This is taking longer than usual ... We couldn't finish checking your account" -
    // over a chain that had already answered. The deadline guards a chain that never settles; once the page has made
    // its decision it must not overrule it, or a reader who just confirmed their email is told something is wrong with
    // their account on their first screen.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<StartPage />);
      await waitFor(() => expect(screen.getByTestId("start-signup")).toBeTruthy());
      await act(async () => { vi.advanceTimersByTime(16000); });
      expect(screen.queryByText(/This is taking longer than usual/i)).toBeNull();
      expect(screen.queryByTestId("start-continue")).toBeNull();
      expect(screen.getByTestId("start-signup"), "the chooser is still the reader's screen").toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the chooser to a bare /start, because naming no destination is not naming Jobs", async () => {
    // 20 Dec: the default destination used to be /jobs, and the Jobs path is the one branch that navigates with no
    // chooser - so a reader who arrived with no destination, which is what a plain signup lands on after the emailed
    // link, went to the feed having never picked a category. With no destination the chooser is the answer.
    window.history.replaceState({}, "", "/start");
    render(<StartPage />);
    await waitFor(() => expect(screen.getByTestId("start-signup")).toBeTruthy());
    expect(screen.getByTestId("start-demo")).toBeTruthy();
    expect(screen.getByText("How do you want to start?")).toBeTruthy();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("shows the chooser when the destination is this page, which is how /signup's default arrives", async () => {
    // /signup names /start as its default destination (signup/page.tsx), so the callback hands the reader back here
    // with `next=/start`. That is still "no destination": the reader has chosen nothing yet.
    window.history.replaceState({}, "", "/start?next=%2Fstart");
    render(<StartPage />);
    await waitFor(() => expect(screen.getByTestId("start-signup")).toBeTruthy());
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("still shows the chooser to a reader who just signed up with no destination", async () => {
    // The plain-signup path: /signup names /start as its default, so the callback leaves the just-signed-up marker and
    // this page with no destination. Without the no-destination branch the marker sends them to
    // pricing -> onboarding -> /start, which is payment before the category they never picked.
    window.history.replaceState({}, "", "/start");
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(screen.getByTestId("start-signup")).toBeTruthy());
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("shows the chooser on the doubly-encoded destination too, so both entry points agree", async () => {
    // The URL the live walk showed the chooser on. The bare one above now agrees with it instead of skipping.
    window.history.replaceState({}, "", "/start?next=%2Fonboarding%3Fnext%3D%252Fjobs");
    render(<StartPage />);
    await waitFor(() => expect(screen.getByTestId("start-signup")).toBeTruthy());
    expect(screen.queryByText("Your signup is not finished yet.")).toBeNull();
  });

  it("does not show the chooser to a signed-in reader whose destination is Jobs", async () => {
    // Owner, 18 Dec 2026: a signed-in visitor who lands on Jobs goes straight to the feed. The chooser, both options
    // and every other destination are untouched; this is the one path where it does not appear.
    window.history.replaceState({}, "", "/start?next=%2Fjobs");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/jobs"));
    expect(screen.queryByTestId("start-signup")).toBeNull();
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(screen.queryByText("How do you want to start?")).toBeNull();
  });

  it("does not show the chooser for a job page under Jobs either", async () => {
    // The bypass is the Jobs path, and a job under it is part of that path.
    window.history.replaceState({}, "", "/start?next=%2Fjobs%2Fabc123");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/jobs/abc123"));
    expect(screen.queryByTestId("start-signup")).toBeNull();
  });

  it("still sends a brand-new signup heading for Jobs through pricing and onboarding", async () => {
    // The ordering that matters: the Jobs bypass must not run before this branch. A reader who just finished signup
    // and is on their way to Jobs goes pricing -> onboarding -> Jobs, unpaid and un-onboarded only until they get
    // there. Removing the ordering (bypass placed before the marker check) fails exactly this case.
    window.history.replaceState({}, "", "/start?next=%2Fjobs");
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(PRICING_HREF_FOR_JOBS));
    expect(nav.replace).not.toHaveBeenCalledWith("/jobs");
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
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/login?returnTo=%2Fsettings"));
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

  it("lands a reader who just finished the demo's sign-up on the category chooser, not the payment gate", async () => {
    // Owner, 18 Dec: "sign up nhi hua he to sign up karake usko catagory choose k liye bolna then dummy score ke sath
    // jobs dikha dena". The tour's exit carries the demo's own marker on the chooser URL, and this tab has just come
    // through the callback, so the gate steps aside for it.
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    window.history.replaceState({}, "", "/start?next=%2Fdemo%3Fdemo%3D1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/demo?demo=1"));
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(window.sessionStorage.getItem(JUST_SIGNED_UP_KEY)).toBeNull();
  });

  it("sends an unpaid account to the marked category step with or without the signup marker, because payment follows it", async () => {
    // Owner, 19 Dec 2026: "catagory choose then view demo me 5 then payment then onboarding". The marked entry is the
    // category step, and it sits BEFORE payment now, so handing a reader there skips nothing. The 18 Dec reason this
    // was gated on the callback's one-shot record - that the entry came after the paywall - no longer holds, which is
    // why the destination decides here and the marker only says how this tab got here.
    window.history.replaceState({}, "", "/start?next=%2Fdemo%3Fdemo%3D1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/demo?demo=1"));
    expect(screen.queryByTestId("start-signup")).toBeNull();
  });

  it("consumes the marker even when the account turns out to be paid, so a later door arrival still chooses", async () => {
    billing.isPro = true;
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(ONBOARDING_HREF));
    expect(window.sessionStorage.getItem(JUST_SIGNED_UP_KEY)).toBeNull();
  });
});
