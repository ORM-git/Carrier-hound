// @vitest-environment jsdom
// 24 Dec 2026, from the live build: a direct load of /jobs?jobFunctionCategory=Healthcare&jobFunctionPill=... ended with
// NO job-function param in the address bar, an empty Active chip and the ordinary ranked list. The page wrote those
// three params to the URL but never read them back, and the sync effect deletes a param whose state is empty - so the
// link looked like it had worked while the feed ran unfiltered. Worse than the skeleton it replaced, which at least
// said it had failed. These cells pin the read.
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

describe("a pick in the top bar's category control", () => {
  it("fires the feed request and carries the pick", async () => {
    // The bar's own path, not the URL: the taxonomy control wrote `jobFunctionCategory` and nothing else happened,
    // because `filterValues` is a useMemo that did not list `selectedJobFunction` among its inputs - so a pick
    // produced an identical object, the fetch effect saw no change, and no request was made. Live on 24 Dec: the
    // pick left "Active:" empty and fired no /api/jobs/recommended call at all.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        if (String(url).includes("/api/jobs/job-functions/count")) {
          return new Response(JSON.stringify({ ok: true, count: 12 }), { status: 200 });
        }
        if (String(url).includes("/api/jobs/job-functions")) {
          return new Response(
            JSON.stringify({
              ok: true,
              categories: [{ category: "Sales", jobs: 40, sections: [{ section: "Account Management", jobs: 10, pills: [{ pill: "Account Executive", jobs: 5 }] }] }],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      })
    );
    render(<JobsPage />);
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    const before = h.calls.length;

    fireEvent.click(screen.getByLabelText(/job category filter/i));
    const option = await screen.findByRole("option", { name: "Sales" });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(h.calls.length).toBeGreaterThan(before);
    }, { timeout: 4000 });
    await waitFor(() => {
      expect(h.calls.some((c: any) => c.jobFunctionCategory === "Sales")).toBe(true);
    }, { timeout: 4000 });
    // And the reader can see what is on: the trigger names the applied category rather than "Category".
    expect(screen.getByLabelText(/job category filter/i).textContent).toContain("Sales");
  });
});

describe("a direct load of a shared job-function link", () => {
  it("keeps the pick in the address bar instead of deleting it", async () => {
    render(<JobsPage />);
    // The strip happened after the first render, so this waits past it rather than racing it.
    await waitFor(() => expect(window.location.search).toContain("jobFunctionPill="));
    expect(window.location.search).toContain("jobFunctionCategory=Healthcare");
    expect(window.location.search).toContain("jobFunctionSection=");
  });

  it("and the feed request carries the pick, not just the address bar", async () => {
    // The cell above pins the address bar, and the address bar is not the product: a param that survives but never
    // reaches the request is the same defect wearing a different hat. Live on 24 Dec the build erased the param and
    // fired two /api/jobs/recommended calls carrying none of it. This asserts the other end - what the page hands the
    // service - so a reader that stops the strip and still never asks for the filter fails here rather than in a
    // screenshot the owner takes himself.
    render(<JobsPage />);
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    await waitFor(() => {
      expect(h.calls.some((c: any) => c.jobFunctionCategory === "Healthcare")).toBe(true);
    }, { timeout: 4000 });
    const withPick = h.calls.find((c: any) => c.jobFunctionCategory === "Healthcare");
    expect(withPick.jobFunctionSection).toBe("Clinical & Regulatory");
    expect(withPick.jobFunctionPill).toBe("Clinical Research Associate");
  });
});
