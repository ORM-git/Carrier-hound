// @vitest-environment jsdom
// Owner, 16 Dec 2026: the sign-in branch offers BOTH options to a reader who has not finished the funnel - the plan
// step and "View demo", each opening what it names. Live walk, 21 Dec 2026: the plan button used to be labelled
// "Sign up" under a sentence saying the signup was not finished, for a reader whose signup was in fact complete.
//
// Owner, 17 Dec 2026: that rule was being overridden here by a "this browser has ever opened the demo" redirect, so a
// returning reader who had looked at the demo days ago never saw the choice at all - the reader the rule is about.
// The choice now stays for every door arrival. The one reader who has already answered it, someone who just finished
// signup at /auth/callback, is continued to the category step by a one-shot marker the callback leaves and this page consumes on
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
import { DEMO_SEEN_KEY, carriedDemoReturn } from "@/lib/demo/demoFunnel";
import { JUST_SIGNED_UP_KEY } from "@/lib/auth/justSignedUp";

// Owner, 27 Dec 2026: "Matches setup pehele". The chooser's plan option opens matches setup, and the plans page
// travels behind it as setup's own `next`, so payment is what the reader reaches once setup is finished.
const SETUP_THEN_PLANS_HREF = "/onboarding?next=%2Fpricing%3Fnext%3D%252Fsettings";
// The path a brand-new signup takes when their destination is Jobs, or when the signup named none (row 178).
const CATEGORY_STEP_FOR_JOBS = "/demo?phase=category&next=%2Fjobs";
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
    expect(nav.push).toHaveBeenCalledWith(SETUP_THEN_PLANS_HREF);
    fireEvent.click(demo);
    expect(nav.push).toHaveBeenCalledWith("/demo");
  });

  it("still offers both options to a reader who has never seen the demo, and both work", async () => {
    render(<StartPage />);
    const signup = await screen.findByTestId("start-signup");
    const demo = await screen.findByTestId("start-demo");
    fireEvent.click(signup);
    expect(nav.push).toHaveBeenCalledWith(SETUP_THEN_PLANS_HREF);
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
    // Setup once, payment once, then the destination: the plans step is queued inside setup's own `next`.
    expect(nav.push).toHaveBeenCalledWith("/onboarding?next=%2Fpricing%3Fnext%3D%252Fjobs");
  });

  it("marks the feed as a replacement when a finished account asked for the setup page, and only then (row 407)", async () => {
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ onboardingCompleted: true }) })) as unknown as typeof fetch;
    for (const [next, marked] of [["%2Fsettings", false], ["%2Fonboarding%3Fnext%3D%252Fjobs", true]] as const) {
      nav.replace.mockClear();
      window.history.replaceState({}, "", `/start?next=${next}`);
      render(<StartPage />);
      await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/jobs"));
      expect(document.cookie.includes("cm_onb_replaced=1")).toBe(marked);
      cleanup();
    }
    document.cookie = "cm_onb_replaced=; max-age=0; path=/; secure";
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

  it.each(["/jobs", "/onboarding"])("sends a brand-new Free signup to the category screen, never to pricing (%s)", async (destination) => {
    // Owner, 18 Dec: signup, category, five open jobs, payment, onboarding. A bare /signup arrives as /onboarding.
    window.history.replaceState({}, "", `/start?next=${encodeURIComponent(destination)}`);
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(CATEGORY_STEP_FOR_JOBS));
    expect(new Set(nav.replace.mock.calls.flat())).toEqual(new Set([CATEGORY_STEP_FOR_JOBS]));
  });

  it("continues a reader who just finished signup at the callback, and consumes the marker", async () => {
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
    render(<StartPage />);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`/demo?phase=category&next=${encodeURIComponent(SETUP_THEN_PLANS_HREF)}`));
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(window.sessionStorage.getItem(JUST_SIGNED_UP_KEY)).toBeNull();
    // Owner, 17 Dec 2026: once this page has decided where the reader goes, it must keep the shell up until the
    // destination paints. Returning nothing here was a blank screen for the length of that navigation.
    expect(screen.getByTestId("app-load-screen")).toBeTruthy();
  });

  it("shows the neutral load screen while the status read is in flight, never the chooser copy", async () => {
    // Owner, 17 Dec 2026: the chooser copy - then "Your signup is not finished yet" - used to paint during the status read,
    // so a reader whose signup IS finished read a sentence that was false about them. The checking phase must show a
    // shell that asserts nothing, and the chooser must only exist for a reader who is actually being asked.
    let release: (value: unknown) => void = () => {};
    globalThis.fetch = (async () => await new Promise((resolve) => { release = resolve; })) as unknown as typeof fetch;
    render(<StartPage />);
    expect(await screen.findByTestId("app-load-screen")).toBeTruthy();
    expect(screen.queryByTestId("start-signup")).toBeNull();
    expect(screen.queryByTestId("start-demo")).toBeNull();
    expect(document.body.textContent).not.toContain("Your account is ready");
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

// The fork used to lose the reader's destination at this button: the address bar said /start?next=%2Fprofile, See plans
// carried it through pricing, and View demo pushed a hardcoded "/demo" and dropped it. The demo keeps its own ending -
// that is a designed acquisition flow - but the destination now survives the choice, so leaving the demo by its own
// exit lands the reader on the page they signed in for instead of a generic feed.
describe("View demo carries the destination the reader signed in for", () => {
  it("remembers a deep-link destination without changing the demo's own address", async () => {
    window.history.replaceState({}, "", "/start?next=%2Fprofile");
    render(<StartPage />);
    const demo = await screen.findByTestId("start-demo");
    fireEvent.click(demo);
    expect(nav.push).toHaveBeenCalledWith("/demo");
    expect(carriedDemoReturn(), "the destination survives the choice").toBe("/profile");
  });
});

// Setup comes before payment since 27 Dec 2026 (owner: "Matches setup pehele"), and the chooser said the reverse.
describe("the chooser says what its buttons do", () => {
  const card = async () => (await screen.findByTestId("start-signup")).closest(".rounded-3xl")!;

  it("tells the reader that setup comes first, then the plan", async () => {
    render(<StartPage />);
    expect((await card()).querySelector("p")!.textContent).toBe(
      "Your account is ready. Set up your matches first, then pick a plan to unlock the full feed. Or look around the demo first, without one.",
    );
  });

  it("keeps its heading", async () => {
    render(<StartPage />);
    expect((await card()).querySelector("h1")!.textContent).toBe("How do you want to start?");
  });

  it("keeps its two buttons, in order", async () => {
    render(<StartPage />);
    expect(Array.from((await card()).querySelectorAll("button"), (button) => button.textContent)).toEqual(["See plans", "View demo"]);
  });

  it("holds one heading, one paragraph and two buttons, and no other text", async () => {
    render(<StartPage />);
    const el = await card();
    expect(["h1,h2,h3,h4", "p", "button"].map((tag) => el.querySelectorAll(tag).length)).toEqual([1, 1, 2]);
    const text = Array.from(el.querySelectorAll("h1,p,button"), (part) => part.textContent).join("");
    expect(document.body.textContent).toBe(text);
  });

  it("opens the demo and remembers where the reader was going", async () => {
    render(<StartPage />);
    fireEvent.click(await screen.findByTestId("start-demo"));
    expect(nav.push.mock.calls).toEqual([["/demo"]]);
    expect(carriedDemoReturn()).toBe("/settings");
  });
});
