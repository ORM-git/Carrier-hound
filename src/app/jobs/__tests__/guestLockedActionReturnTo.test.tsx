// @vitest-environment jsdom
// 12 Dec: a guest who taps a locked action is sent onward, and the return path has to carry the job they tapped.
// Without the id the reader lands on a bare /jobs and loses the posting they clicked - a silent loss that no
// assertion covered, so deleting the id argument went unnoticed.
// 16 Dec (owner): the destination changed from the login door to the sign-up form - his order is demo, then signup -
// and the return path is the part that must not change with it.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
  h.user = null; // a guest
  h.isPro = false;
  h.transport = async () => page([fixtureJob(1)], true);
});
afterEach(() => cleanup());

describe("a guest's locked action", () => {
  it("sends the reader to signup with the job they tapped in the return path", async () => {
    render(<JobsPage />);
    await flush();
    await settle();

    const card = await screen.findByTestId("job-card", undefined, { timeout: 10000 });
    const apply = within(card).getAllByRole("button", { name: /apply/i })[0];
    await act(async () => {
      apply.click();
    });

    const pushed = h.router.push.mock.calls.map(([url]) => decodeURIComponent(String(url)));
    // The sign-up form, carrying the card: /signup reads `next` and hands it to /auth/callback, so the reader returns
    // to this job after payment and onboarding. Not the login door - that asks a demo reader to choose again.
    expect(pushed.some((url) => url.startsWith("/signup?next=") && url.includes("/jobs?id=fx-1"))).toBe(true);
    expect(pushed.some((url) => url.startsWith("/login"))).toBe(false);
  });
});
