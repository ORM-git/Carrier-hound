// @vitest-environment jsdom
/**
 * A card-level Apply is measured (main, 28 Dec 2026).
 *
 * PostHog, 20-27 Dec: of the 26 people who saw /jobs and opened no job, 3 clicked Apply directly on the feed (4 clicks)
 * and `job_viewed` never fired. The reason is not a broken event: the Pro branch cannot click Apply without setting
 * `selectedJob`, so a Pro apply always fires `job_viewed` - which means every one of those clicks came from a LOCKED row
 * and went to /pricing or /signup. They were never job views, and nothing recorded them at all.
 *
 * So the number that was missing is "3 people tried to apply and hit a paywall", the most valuable event in this funnel.
 * These cells pin both outcomes, and that the Pro path still fires `job_viewed`.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const captured = vi.hoisted(() => ({ events: [] as Array<{ event: string; props: any }> }));
vi.mock("@/lib/analytics/posthog", () => ({
  phCapture: (event: string, props?: any) => { captured.events.push({ event, props }); },
  REPLAY_MASK_TEXT_SELECTOR: "[data-ph-mask]",
}));
vi.mock("@/lib/jobs/useRequiredYearsCapability", () => ({ useRequiredYearsCapability: () => ({
  ready: null, checking: false, capabilities: { industryFilter: true, companyTypeFilter: true }, refresh: vi.fn(async () => true),
}) }));
vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const settle = async () => {
  await act(async () => { await flush(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
const applyClicks = () => captured.events.filter((e) => e.event === "card_apply_clicked");
const viewed = () => captured.events.filter((e) => e.event === "job_viewed");

async function mount() {
  h.desktop = true;
  window.history.replaceState(null, "", "/jobs");
  render(<JobsPage />);
  await settle();
}

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  captured.events.length = 0;
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.prefs = { countryCode: "IN" } as any;
  h.transport = async () => page([fixtureJob(1, { type: "full-time", applyUrl: "https://employer.example/apply" } as any)], false, 1);
});
afterEach(() => { cleanup(); });

describe("a card-level Apply is measured", () => {
  it("a Pro reader's card Apply reports the detail outcome, and the detail open still fires", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    await mount();

    const apply = screen.getAllByRole("button", { name: /^Apply$/ })[0];
    await act(async () => { fireEvent.click(apply); });
    await settle();

    const clicks = applyClicks();
    expect(clicks.length, "the card's Apply left no trace").toBeGreaterThan(0);
    expect(clicks[0].props).toMatchObject({ surface: "card", outcome: "detail" });
    // The path that was already measured must keep working: opening the detail still reports a view.
    expect(viewed().length, "the Pro apply no longer fires job_viewed").toBeGreaterThan(0);
  });

  it("a signed-out reader's card Apply reports the signup, not the paywall", async () => {
    // The two locked outcomes are different questions: a guest needs an account, a Free reader needs a plan. Reporting
    // them as one number would make the paywall look like a signup problem.
    h.user = null;
    h.isPro = false;
    h.proDefinitive = true;
    await mount();

    const apply = screen.getAllByRole("button", { name: /^Apply$/ })[0];
    await act(async () => { fireEvent.click(apply); });
    await settle();

    const clicks = applyClicks();
    expect(clicks.length, "a guest's Apply tap left no trace").toBeGreaterThan(0);
    expect(clicks[0].props).toMatchObject({ surface: "card", outcome: "signup" });
  });

  it("the phone layout reports its own surface, so the two layouts stay separable", async () => {
    h.user = { id: "u-1", email: "reader@example.com" } as any;
    h.isPro = false;
    h.proDefinitive = true;
    h.desktop = false; // 390px: the phone list, where its own Apply control lives
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await settle();

    const apply = document.querySelector('[data-mobile-list-apply="true"]') as HTMLElement;
    expect(apply, "the phone list rendered no Apply control").toBeTruthy();
    await act(async () => { fireEvent.click(apply); });
    await settle();

    const clicks = applyClicks();
    expect(clicks.length, "a phone Apply tap left no trace").toBeGreaterThan(0);
    expect(clicks[0].props).toMatchObject({ surface: "card-mobile", outcome: "plans" });
  });

  it("a locked reader's card Apply reports the plans destination, not a detail", async () => {
    // A Free reader: the card's Apply is the locked pill. Red before this card: nothing at all was captured, which is
    // how 3 readers who tried to convert were counted as readers who did nothing.
    h.isPro = false;
    h.proDefinitive = true;
    await mount();

    const apply = screen.getAllByRole("button", { name: /^Apply$/ })[0];
    await act(async () => { fireEvent.click(apply); });
    await settle();

    const clicks = applyClicks();
    expect(clicks.length, "a blocked tap left no trace").toBeGreaterThan(0);
    expect(clicks[0].props).toMatchObject({ surface: "card", outcome: "plans" });
    expect(clicks[0].props.jobId).toBeTruthy();
  });

  it("a card Apply is its own event, not the detail's", async () => {
    // `job_apply_clicked` is the DETAIL's Apply (page.tsx:5027). A card apply that reused it would inflate the detail
    // funnel and re-bury the very tap this card exists to surface.
    h.isPro = false;
    h.proDefinitive = true;
    await mount();

    const apply = screen.getAllByRole("button", { name: /^Apply$/ })[0];
    await act(async () => { fireEvent.click(apply); });
    await settle();

    expect(captured.events.filter((e) => e.event === "job_apply_clicked").length,
      "a card Apply reported itself as the detail's Apply").toBe(0);
    expect(applyClicks().length).toBeGreaterThan(0);
  });

  it("a requisition Apply inside the openings list reports the employer outcome, and stays a new-tab ATS link", async () => {
    // Two rows sharing company and title are one card standing for two requisitions, and each requisition carries its
    // own Apply link to the employer's own site. That apply fired nothing at all: `card_apply_clicked` only saw the
    // card's own pill, and no detail open means no `job_viewed` either - so a Pro reader converting from the expander
    // was invisible in both events. Red before this card: zero events for the click.
    h.isPro = true;
    h.proDefinitive = true;
    h.transport = async () => page([
      fixtureJob(1, { company: "Samecorp", title: "Same Role", applyUrl: "https://ats.example/req-1" } as any),
      fixtureJob(2, { company: "Samecorp", title: "Same Role", applyUrl: "https://ats.example/req-2" } as any),
    ], false, 2);
    await mount();

    await act(async () => { fireEvent.click(screen.getByTestId("openings-toggle")); });
    await settle();

    const list = screen.getByTestId("openings-list");
    const reqApply = Array.from(list.querySelectorAll("a"))
      .find((a) => a.textContent?.trim() === "Apply") as HTMLAnchorElement | undefined;
    expect(reqApply, "the expander rendered no requisition apply link").toBeTruthy();
    await act(async () => { fireEvent.click(reqApply!); });
    await settle();

    const clicks = applyClicks();
    expect(clicks.length, "a requisition apply left no trace").toBeGreaterThan(0);
    expect(clicks[0].props).toMatchObject({ surface: "card", outcome: "employer" });
    // The measurement must not have changed the link: same destination, still a new tab, still no tab opener.
    expect(reqApply!.getAttribute("href")).toBe("https://ats.example/req-1");
    expect(reqApply!.getAttribute("target")).toBe("_blank");
    expect(reqApply!.getAttribute("rel")).toBe("noopener noreferrer");
    // And the click still does not bubble to the card: no detail opened, so no `job_viewed`.
    expect(viewed().length, "the requisition apply opened a detail").toBe(0);
  });

  it("the phone layout's requisition Apply reports its own surface, so the two layouts stay separable", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    h.desktop = false;
    h.transport = async () => page([
      fixtureJob(1, { company: "Samecorp", title: "Same Role", applyUrl: "https://ats.example/req-1" } as any),
      fixtureJob(2, { company: "Samecorp", title: "Same Role", applyUrl: "https://ats.example/req-2" } as any),
    ], false, 2);
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await settle();

    await act(async () => { fireEvent.click(screen.getByTestId("openings-toggle")); });
    await settle();

    const list = screen.getByTestId("openings-list-mobile");
    const reqApply = Array.from(list.querySelectorAll("a"))
      .find((a) => a.textContent?.trim() === "Apply") as HTMLAnchorElement | undefined;
    expect(reqApply, "the phone expander rendered no requisition apply link").toBeTruthy();
    await act(async () => { fireEvent.click(reqApply!); });
    await settle();

    const clicks = applyClicks();
    expect(clicks.length, "a phone requisition apply left no trace").toBeGreaterThan(0);
    expect(clicks[0].props).toMatchObject({ surface: "card-mobile", outcome: "employer" });
  });
});
