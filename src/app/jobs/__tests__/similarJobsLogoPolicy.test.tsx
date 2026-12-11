// @vitest-environment jsdom
// Row 44 rollout: the detail's Similar rail applies the same settled logo hide policy as the jobs list
// (Pro, employer shown); Free/masked rows are untouched. The page owns the filtering, so the detail is
// mocked down to a prop capture and the card rendering itself is covered in similarJobsLogoCard.test.tsx.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
const noSource = { logoUrl: null, companyLogoUrl: null, companyDomain: null };

beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); captured = null; h.user = USER; });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

async function openFirst() {
  await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
  fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
  await flush();
  expect(captured?.job?.id).toBe("fx-1");
}

// Owner, 4 Dec: a known-Free tap goes to the starting page, so the Free case reaches the detail through the deep link instead.
async function openFirstByLink() {
  window.history.replaceState(null, "", "/jobs?jobId=fx-1");
  render(<JobsPage />);
  await flush();
  await waitFor(() => expect(captured?.job?.id).toBe("fx-1"));
}

const simIds = () => Array.from(document.querySelectorAll('[data-testid="sim-item"]')).map((el) => el.getAttribute("data-job-id"));

describe("row 44 rollout: Similar jobs rail hide policy", () => {
  it("Pro: a similar job with no logo source is not listed; logoed ones still are", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1), fixtureJob(2), fixtureJob(3, noSource), fixtureJob(4, { category: "design" })], false, 4);
    render(<JobsPage />);
    await flush();
    await openFirst();
    // fx-2 same category (logoed): shown. fx-3 same category but no logo source: hidden. fx-4 country fallback: shown.
    expect(simIds()).toEqual(["fx-2", "fx-4"]);
  });

  it("Free (masked): similar rows carry no logo and all stay listed", async () => {
    h.isPro = false;
    const masked = (i: number) => fixtureJob(i, { company: "Verified Employer", logoUrl: null, companyLogoUrl: null, companyDomain: null, applyUrl: "" });
    h.transport = async () => page([masked(1), masked(2), masked(3)], false, 3);
    h.byId = async (id: string) => (id === "fx-1" ? masked(1) : null);
    await openFirstByLink();
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
  });

  it("Pro unlock failure (locked detail): no filtering, masked similar rows stay listed", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1, { proUnlockError: true } as any), fixtureJob(2, noSource), fixtureJob(3)], false, 3);
    render(<JobsPage />);
    await flush();
    await openFirst();
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
  });

  it("a render-time logo failure reported from a Similar card leaves it in the rail (a load failure is ordering, not hiding)", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1), fixtureJob(2), fixtureJob(3)], false, 3);
    render(<JobsPage />);
    await flush();
    await openFirst();
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
    expect(typeof captured.onSimilarLogoUnresolved).toBe("function");
    act(() => captured.onSimilarLogoUnresolved("fx-2"));
    await flush();
    // #44's render-time clause is ordering now, not visibility (owner, 11 Dec): the rail keeps the card.
    expect(simIds()).toEqual(["fx-2", "fx-3"]);
  });
});
