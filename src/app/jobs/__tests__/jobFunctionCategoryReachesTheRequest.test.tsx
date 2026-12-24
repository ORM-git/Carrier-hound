// @vitest-environment jsdom
// Live walk, 23 Dec 2026, Pro with the network watched: pick Healthcare in the Category filter, press Confirm - the
// URL took `jobFunctionCategory=Healthcare`, the Active row filled, and the request carried NO category at all. The
// page held the value; the request builder dropped it. And loading `/jobs?jobFunctionCategory=Healthcare` directly
// dropped the param on load and fired an unfiltered request, so the filter could not survive a reload or a link.
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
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

const SERVICE = fs.readFileSync(path.join(__dirname, "..", "..", "..", "lib", "jobs", "service.ts"), "utf8");
// The harness builder, not a hand-written literal: a literal typed shorter than `LiveJob[]` is the fixture bug that
// keeps reaching CI, and it hides a missing field instead of failing on it.
const JOBS = [fixtureJob(1, { title: "Data Engineer", company: "Acme" })];

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

const lastCall = () => h.calls[h.calls.length - 1] as any;

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.isPro = true;
  h.prefs = null;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the Jobright job function reaches the feed request", () => {
  it("a direct link survives the load and is sent with the request", async () => {
    await mount("/jobs?jobFunctionCategory=Healthcare");
    // The param is not dropped from the URL...
    expect(window.location.search).toContain("jobFunctionCategory=Healthcare");
    // ...and the feed asks for it. The defect: the page held the value and the request carried nothing.
    expect(lastCall()?.jobFunctionCategory).toBe("Healthcare");
  });

  it("all three of the taxonomy's params travel together", async () => {
    await mount("/jobs?jobFunctionCategory=Healthcare&jobFunctionSection=clinical&jobFunctionPill=nursing");
    expect(lastCall()?.jobFunctionCategory).toBe("Healthcare");
    expect(lastCall()?.jobFunctionSection).toBe("clinical");
    expect(lastCall()?.jobFunctionPill).toBe("nursing");
  });

  it("getLiveJobs reads the three off its own options before it sets them", () => {
    // The second half of the same defect, held at the source: the builder sent `category` and nothing else, so even a
    // page holding the value produced a request without it. A guard because the failure is silent - the URL looks
    // right, the list simply never narrows.
    //
    // Both halves are checked, because the first version of this fix set the params without reading them off
    // `options`: the identifiers were not in scope at all and CI said `Cannot find name` three times. A cell that
    // only greps for the `set` lines passes over exactly that mistake, so the destructuring is asserted too.
    const body = SERVICE.slice(SERVICE.indexOf("export async function getLiveJobs"));
    const destructured = body.slice(0, body.indexOf("} = options;"));
    for (const key of ["jobFunctionCategory", "jobFunctionSection", "jobFunctionPill"]) {
      expect(destructured, `${key} is set in getLiveJobs but never read off its options`).toContain(key);
      expect(SERVICE.includes(`recParams.set("${key}"`), `${key} is no longer sent by the recommended builder`).toBe(true);
    }
  });
});
