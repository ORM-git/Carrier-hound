// @vitest-environment jsdom
// Real page transitions with fixture transport, deterministic browser scroll, and a detail DOM marker.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
// The stub mirrors the component's own masking rule (`isUnlocked = isPro && !proUnlockError`), so a case can tell
// "the detail is on screen" from "the detail is on screen with the reader's cached score printed on it".
vi.mock("@/components/jobs/JobDetailView", () => ({ default: ({ job, isPro }: any) => <div data-testid="review-detail" data-score={isPro ? JSON.stringify(job.matchScore) : null} data-pro={String(isPro)} /> }));
import JobsPage from "@/app/jobs/page";
beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);
describe("independent page memo entitlement", () => {
  it("a selected stale score is retained for Pro", async () => {
    // Split 15 Dec from the old it.each: the Pro half is unchanged, the Free half can no longer stand on the detail
    // because a Free reader is not shown one. The subject is still "whose score survives a selection".
    h.isPro = true; h.user = { id: "review-user", email: "review@example.invalid" };
    h.transport = async () => page([fixtureJob(1, { matchScore: 87 })], false);
    window.history.replaceState(null, "", "/jobs"); render(<JobsPage />); await flush();
    fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]); await flush();
    await waitFor(() => expect(screen.getByTestId("review-detail")).toBeTruthy());
    expect(screen.getByTestId("review-detail").getAttribute("data-score")).toBe("87");
  });

  it("a Free reader's address-named job opens locked, so the cached score in its payload is never printed", async () => {
    // Owner, 19 Dec 2026, approved via main at 11:51 ("back to jobs wala ko fix kardo"): the job the address names is
    // the one arrival that must not bounce to Pricing, because the pricing page's Back to jobs points at exactly this
    // URL and a bounce sends the reader back to the page they just left. It opens, locked. The subject of this case is
    // unchanged - whose cached score survives a selection - and the answer must still be "not a Free reader's": the
    // row carries 87, the shell renders, and 87 is not on it.
    h.isPro = false; h.user = { id: "review-user", email: "review@example.invalid" };
    h.transport = async () => page([fixtureJob(1, { matchScore: 87 })], false);
    h.byId = async () => fixtureJob(1, { matchScore: 87 });
    window.history.replaceState(null, "", "/jobs?jobId=fx-1"); render(<JobsPage />); await flush();
    await waitFor(() => expect(screen.getByTestId("review-detail")).toBeTruthy());
    expect(screen.getByTestId("review-detail").getAttribute("data-pro")).toBe("false");
    expect(screen.getByTestId("review-detail").getAttribute("data-score")).toBeNull();
    expect(h.router.push).not.toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=/));
    expect(screen.queryByTestId("job-tap-upgrade-screen")).toBeNull();
  });

  it("same selected detail is closed when the subscription downgrades", async () => {
    // Owner, 15 Dec: the detail is Pro's alone, so a downgrade does not merely strip its score - it closes the page.
    // The stale cached 87 is the thing being guarded, and it is now unreachable rather than blanked.
    h.isPro = true; h.user = { id: "review-user", email: "review@example.invalid" };
    h.transport = async () => page([fixtureJob(1, { matchScore: 87 })], false);
    window.history.replaceState(null, "", "/jobs"); render(<JobsPage />); await flush();
    fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]); await flush();
    expect(screen.getByTestId("review-detail").getAttribute("data-score")).toBe("87");
    h.isPro = false;
    await act(async () => { window.dispatchEvent(new Event("careermonke_pro_updated")); }); await flush();
    // Whatever the downgrade resolves to - the paywall once the plan is definitive, the masked feed while it is not -
    // the detail and the cached 87 that lived on it are gone.
    expect(screen.queryByTestId("review-detail")).toBeNull();
  });

});
