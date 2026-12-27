// @vitest-environment jsdom
// Owner call, 12 Dec: the row-44 logo hide policy is gone. A job with no employer logo source renders the letter
// block instead of disappearing, and a logo that fails to load no longer changes how many jobs exist. These tests
// fail if any of that hiding comes back - on the feed list or on the detail's Similar rail.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { flush, fixtureJob, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

let captured: any = null;
vi.mock("@/components/jobs/JobDetailView", () => ({
  default: (p: any) => {
    captured = p;
    return (
      <section data-testid="detail-dom" data-id={p.job.id}>
        {(p.similarJobs || []).map((j: any) => (
          <span key={j.id} data-testid="sim-item" data-job-id={j.id} />
        ))}
      </section>
    );
  },
}));

import JobsPage from "@/app/jobs/page";

const USER = { id: "sim-logo-user", email: "fixture@example.invalid" };
const noSource = { logoUrl: null, companyLogoUrl: null, companyDomain: null, applyUrl: "" };

beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); captured = null; h.user = USER; });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

async function openFirst() {
  await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
  fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
  await flush();
  expect(captured?.job?.id).toBe("fx-1");
}

const simIds = () => Array.from(document.querySelectorAll('[data-testid="sim-item"]')).map((el) => el.getAttribute("data-job-id"));
const cardIds = () => Array.from(document.querySelectorAll('[data-testid="job-card"]')).map((el) => el.getAttribute("data-job-id"));

describe("no employer logo never removes a job (owner call, 12 Dec)", () => {
  it("Pro feed: every row renders, including rows with no logo source at all", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1), fixtureJob(2, noSource), fixtureJob(3, noSource)], false, 3);
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(cardIds().length).toBe(3));
    expect(cardIds()).toEqual(["fx-1", "fx-2", "fx-3"]);
  });

  it("Pro Similar rail: a similar job with no logo source is still listed", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1), fixtureJob(2), fixtureJob(3, noSource), fixtureJob(4, { category: "design" })], false, 4);
    render(<JobsPage />);
    await flush();
    await openFirst();
    expect(simIds()).toEqual(["fx-2", "fx-3", "fx-4"]);
  });

  it("Free (masked): a job with no employer logo stays on the feed", async () => {
    // Re-pointed 15 Dec. The similar-jobs rail lives inside the detail, and a Free reader is no longer shown one, so
    // the 12 Dec owner call this guarded - "no employer logo never removes a job" - is asserted on the surface they
    // do see. Three rows without a logo, all three still on the feed, none of them carrying an employer image.
    h.isPro = false;
    const masked = (i: number) => fixtureJob(i, { company: "Verified Employer", logoUrl: null, companyLogoUrl: null, companyDomain: null, applyUrl: "" });
    h.transport = async () => page([masked(1), masked(2), masked(3)], false, 3);
    render(<JobsPage />);
    await flush();
    const cards = await screen.findAllByTestId("job-card", undefined, { timeout: 10000 });
    expect(cards).toHaveLength(3);
    // Both trees render (phone and desktop), so a card may hold more than one masked logo.
    cards.forEach((card) => expect(within(card).getAllByTestId("company-logo-locked").length).toBeGreaterThan(0));
  });

  it("Pro unlock failure (locked detail): masked similar rows stay listed", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1, { proUnlockError: true } as any), fixtureJob(2, noSource), fixtureJob(3)], false, 3);
    render(<JobsPage />);
    await flush();
    await openFirst();
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
  });

  it("a render-time logo failure no longer hides the job, and the page no longer wires the callback", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1), fixtureJob(2), fixtureJob(3)], false, 3);
    render(<JobsPage />);
    await flush();
    await openFirst();
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
    // The failed-load path was deleted with the policy: there is no callback left for a card to report into.
    expect(captured.onSimilarLogoUnresolved).toBeUndefined();
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
  });
});
