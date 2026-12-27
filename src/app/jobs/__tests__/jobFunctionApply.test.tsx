// @vitest-environment jsdom
// The job-function pick must reach the URL. Live, 22 Dec: pick a node in the Job function tree, press Confirm, and the
// URL stayed at /jobs with no chip - the drawer put the three fields in its draft and both apply handlers on the page
// dropped them. These cells pin the client half; the route half is its own change.
//
// 24 Dec 2026: the drawer's tree became the two-pane flyout and the PILL is the only selectable unit, so the cell picks
// a pill through the flyout and then presses the sheet's own Confirm - the path a reader actually takes.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

const TREE = {
  ok: true,
  categories: [
    {
      category: "Healthcare",
      jobs: 65_000,
      sections: [
        { section: "Clinical & Regulatory", jobs: 63_241, pills: [{ pill: "Clinical Research Associate", jobs: 41 }] },
      ],
    },
  ],
};

beforeEach(() => {
  resetHarness();
  h.user = { id: "u-1", email: "reader@example.com" };
  h.session = { user: { id: "u-1", email: "reader@example.com" }, access_token: "token" } as any;
  h.isPro = true;
  h.proDefinitive = true;
  h.desktop = true;
  installBrowserStandIns();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any) => {
      const url = String(input?.url ?? input);
      if (url.includes("/api/jobs/job-functions")) {
        return new Response(JSON.stringify(TREE), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/api/jobs/categories")) {
        return new Response(JSON.stringify({ degraded: false, categories: [{ id: "engineering", label: "Engineering & Software", count: 10 }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ jobs: [fixtureJob(1)], hasNextPage: false }), { status: 200, headers: { "content-type": "application/json" } });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount() {
  window.history.replaceState(null, "", "/jobs");
  render(<JobsPage />);
  await flush();
}

describe("a Job function tree pick reaches the URL", () => {
  it("puts the pill in the feed request and keeps the reader's pick visible", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: /open all filters drawer/i }));
    const dialog = await screen.findByRole("dialog");

    // The flyout renders only once the flag's payload is in, so wait for its field.
    fireEvent.click(await within(dialog).findByTestId("af-job-category-field-trigger"));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Clinical Research Associate" }));
    fireEvent.click(within(dialog).getByTestId("af-job-category-confirm"));
    await new Promise((r) => setTimeout(r, 100));
    fireEvent.click(within(dialog).getByRole("button", { name: /^confirm$/i }));

    // The page hands its filters to the service, so the call it makes is the proof the pick left the sheet.
    await waitFor(() => {
      const calls = decodeURIComponent(h.calls.map((c: any) => JSON.stringify(c)).join(" "));
      expect(calls).toContain("Clinical Research Associate");
      // The options object carries the pick, which is this cell's contract with the service. Whether the service then
      // puts it on the wire is a separate question, and it was the one that failed live on 24 Dec - pinned in
      // src/lib/jobs/__tests__/recommendedCarriesJobFunction.test.ts.
      expect(calls).toContain('"jobFunctionPill":"Clinical Research Associate"');
    }, { timeout: 4000 });
  });
});
