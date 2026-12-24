// @vitest-environment jsdom
// 24 Dec 2026, from the live build: a direct load of /jobs?jobFunctionCategory=Healthcare&jobFunctionPill=... ended with
// NO job-function param in the address bar, an empty Active chip and the ordinary ranked list. The page wrote those
// three params to the URL but never read them back, and the sync effect deletes a param whose state is empty - so the
// link looked like it had worked while the feed ran unfiltered. Worse than the skeleton it replaced, which at least
// said it had failed. These cells pin the read.
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

const SHARED =
  "/jobs?jobFunctionCategory=Healthcare&jobFunctionSection=Clinical%20%26%20Regulatory&jobFunctionPill=Clinical%20Research%20Associate";

beforeEach(() => {
  resetHarness();
  h.user = { id: "u-1", email: "reader@example.com" };
  h.session = { user: { id: "u-1", email: "reader@example.com" }, access_token: "token" } as any;
  h.isPro = true;
  h.proDefinitive = true;
  h.desktop = true;
  installBrowserStandIns();
  window.history.replaceState(null, "", SHARED);
});

describe("a direct load of a shared job-function link", () => {
  it("keeps the pick in the address bar instead of deleting it", async () => {
    render(<JobsPage />);
    // The strip happened after the first render, so this waits past it rather than racing it.
    await waitFor(() => expect(window.location.search).toContain("jobFunctionPill="));
    expect(window.location.search).toContain("jobFunctionCategory=Healthcare");
    expect(window.location.search).toContain("jobFunctionSection=");
  });
});
