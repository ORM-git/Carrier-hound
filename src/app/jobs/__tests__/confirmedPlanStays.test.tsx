// @vitest-environment jsdom
// M0, 30 Dec 2026: a paying reader was drawn as Free on /jobs - "Upgrade to Pro" in the bar, the Free pill, the Pro
// filters locked - while the same page still drew them signed in, and /resume and /tracker, which use the account's own
// read alone, drew Pro in the same minute. It held through two full page loads, and nothing on screen said why.
//
// Two reads answer "is this reader Pro" here: the account's read and the feed's answer. The feed's answer is handled by
// the render that sent the request, before the account's read has landed, so it wrote its own "not Pro" over a plan that
// was confirmed in between. A request the server answered as a guest says "not Pro" about nobody.
//
// The rule these cells pin, in every order: an unconfirmed answer never replaces a confirmed one.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// The bar is where the reader is told their plan, so it is read as the claim the page hands it.
vi.mock("@/components/shell/AppTopBar", () => ({
  default: (props: any) => <div data-testid="bar-plan">{props.isPro === undefined ? "unknown" : props.isPro ? "pro" : "free"}</div>,
}));

import JobsPage from "@/app/jobs/page";

type Plan = { isPro: boolean; isDefinitive: boolean };
const PRO: Plan = { isPro: true, isDefinitive: true };
const FREE: Plan = { isPro: false, isDefinitive: true };
const NO_ANSWER: Plan = { isPro: false, isDefinitive: false };

const guestAnswer = () => ({
  ...page([1, 2].map((i) => fixtureJob(i, { company: "Verified Employer", comp_masked: true, matchScore: null, scoreBasis: "not-computed" } as any)), false, 2),
  isPro: false,
});
const proAnswer = () => ({
  ...page([1, 2].map((i) => fixtureJob(i, { comp_masked: false, matchScore: 84, scoreBasis: "computed" } as any)), false, 2),
  isPro: true,
});

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await flush(); });
};
const past = async (ms: number) => {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  await settle();
};
const bar = () => screen.getAllByTestId("bar-plan")[0].textContent;

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro-reader", email: "fixture@example.invalid" };
});
afterEach(cleanup);

describe("a confirmed Pro plan stays on /jobs", () => {
  it("the feed answers 'not Pro' after the account read confirmed Pro: the reader stays Pro", async () => {
    const billing = deferred<Plan>();
    const feed = deferred<any>();
    h.proRead = () => billing.promise;
    h.transport = async () => (h.calls.length === 1 ? feed.promise : guestAnswer());
    render(<JobsPage />);
    await past(400); // past the page's wait for the plan: the feed request leaves with the plan not known yet
    expect(h.calls.length).toBe(1);

    billing.resolve(PRO);
    await settle();
    expect(bar()).toBe("pro");

    feed.resolve(guestAnswer());
    await settle();
    expect(bar()).toBe("pro");
  }, 20000);

  it("the feed answers 'not Pro' first and the account read confirms Pro after it", async () => {
    const billing = deferred<Plan>();
    h.proRead = () => billing.promise;
    h.transport = async () => guestAnswer();
    render(<JobsPage />);
    await past(400);
    expect(bar()).toBe("unknown"); // "not Pro" from the feed confirms nothing

    billing.resolve(PRO);
    await settle();
    expect(bar()).toBe("pro");
  }, 20000);

  it.each([
    ["does not answer", NO_ANSWER],
    ["answers Free", FREE],
  ])("the feed says Pro and the account read %s: the server's word stands", async (_label, late) => {
    const billing = deferred<Plan>();
    h.proRead = () => billing.promise;
    // Only the first answer arrives, so nothing but the rule itself can put the plan back.
    h.transport = async () => (h.calls.length === 1 ? proAnswer() : new Promise<any>(() => {}));
    render(<JobsPage />);
    await past(400);
    expect(bar()).toBe("pro");

    billing.resolve(late);
    await settle();
    expect(bar()).toBe("pro");
  }, 20000);

  it("a later read that gets no answer does not take the plan away, and one that says Free does", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    h.transport = async () => proAnswer();
    render(<JobsPage />);
    await settle();
    expect(bar()).toBe("pro");

    h.proRead = async () => NO_ANSWER;
    await act(async () => { window.dispatchEvent(new Event("careermonke_pro_updated")); });
    await settle();
    expect(bar()).toBe("pro");

    h.proRead = async () => FREE;
    h.transport = async () => guestAnswer(); // the server agrees: the plan has ended
    await act(async () => { window.dispatchEvent(new Event("careermonke_pro_updated")); });
    await settle();
    expect(bar()).toBe("free");
  }, 20000);

  it("the guest's own plan read lands after the session did: it is about nobody and changes nothing", async () => {
    const asGuest = deferred<Plan>();
    const reader = h.user;
    h.user = null;
    h.proRead = () => asGuest.promise;
    h.transport = () => new Promise<any>(() => {}); // the feed says nothing here: the plan is the account read's alone
    render(<JobsPage />);
    await past(1200);

    h.user = reader;
    h.proRead = async () => PRO;
    await act(async () => { h.authCallback?.("SIGNED_IN", { user: reader }); });
    await past(400);
    expect(bar()).toBe("pro");

    asGuest.resolve(FREE);
    await settle();
    expect(bar()).toBe("pro");
  }, 20000);

  it("a guest's Free is not held against the reader who signs in: a plan read with no answer is 'not known'", async () => {
    const reader = h.user;
    h.user = null;
    h.proRead = async () => FREE;
    h.transport = async () => guestAnswer();
    render(<JobsPage />);
    await past(1200);

    h.user = reader;
    h.proRead = async () => NO_ANSWER;
    await act(async () => { h.authCallback?.("SIGNED_IN", { user: reader }); });
    await past(400);
    expect(bar()).toBe("unknown");
  }, 20000);
});
