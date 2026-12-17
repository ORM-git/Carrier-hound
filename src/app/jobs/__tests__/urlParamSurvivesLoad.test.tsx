// @vitest-environment jsdom
// Owner, 17 Dec: a parameter that is in the URL at load must still be there once the page has settled (#1856).
//
// Measured on 2bfc69d0 / buildId 6171955ba409: a cold load of /jobs?category=retail lost the parameter between 54ms and
// about 1.5s, pathname stayed /jobs, and it stayed empty afterwards. 4 of 10 identical cold loads in one batch stripped
// and stayed stripped, 6 kept it. Same URL, same browser, same session - a race, which is why an assertion taken at one
// instant passed in both directions.
//
// So the invariant here is not "the URL looks right at some moment". It is: no write the page makes may drop a
// parameter that was in the URL at load, and the settled URL must still carry it. Both are asserted, because the strip
// has been seen as a permanent state and as a flicker that came back.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const catalog = vi.hoisted(() => ({
  options: [
    { id: "retail", label: "Retail", count: 12 },
    { id: "engineering", label: "Engineering", count: 40 },
  ],
  loading: false,
  degraded: false,
  approximate: false,
}));

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/jobs/useCategoryCatalog", () => ({ useCategoryCatalog: () => catalog }));

import JobsPage from "@/app/jobs/page";

const basePrefs = {
  roles: [] as string[],
  categories: [] as string[],
  employmentTypes: [] as string[],
  locations: [] as string[],
  remotePreference: "any",
  onboardingCompleted: true,
  eligibilityFilter: true,
  excludedSkills: [] as string[],
  updatedAt: "2026-12-14T00:00:00.000Z",
};

/** Every URL the page wrote, in order, as path + search. */
let writes: string[] = [];

const settledUrl = () => window.location.pathname + window.location.search;

const loadAt = async (search: string) => {
  window.history.replaceState(null, "", `/jobs${search}`);
  writes = [];
  render(<JobsPage />);
  // Long enough for the URL read, the preferences read and the first feed request to land: the strip was measured
  // between 54ms and 1.5s, and the page has to be given the whole of that window to misbehave.
  await flush(40);
  return { writes: [...writes], settled: settledUrl() };
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  // The page writes through router.replace; wired to perform it, so a write is a real URL and not just a call.
  h.router.replace.mockImplementation((u: string) => {
    writes.push(u);
    window.history.replaceState(null, "", u);
  });
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.prefs = { ...basePrefs };
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a parameter in the URL at load survives the load (#1856)", () => {
  it("keeps a single-parameter load: ?category=retail", async () => {
    const { writes, settled } = await loadAt("?category=retail");
    // No write dropped it, at any point in the load.
    const dropped = writes.filter((u) => !new URLSearchParams(u.split("?")[1] || "").get("category"));
    expect(dropped, `a write dropped category= from the URL: ${JSON.stringify(writes)}`).toEqual([]);
    // And it is still there once everything has settled.
    expect(new URLSearchParams(settled.split("?")[1] || "").get("category")).toBe("retail");
  });

  it("keeps the category in a two-parameter load: ?category=retail&q=engineer", async () => {
    const { writes, settled } = await loadAt("?category=retail&q=engineer");
    const dropped = writes.filter((u) => !new URLSearchParams(u.split("?")[1] || "").get("category"));
    expect(dropped, `a write dropped category= from the URL: ${JSON.stringify(writes)}`).toEqual([]);
    const params = new URLSearchParams(settled.split("?")[1] || "");
    expect(params.get("category")).toBe("retail");
    // The legacy alias is the page's to rewrite; the filter it stood for is not.
    expect(params.get("search")).toBe("engineer");
  });

  it("keeps the category on the deterministic page-2 case: ?category=retail&page=2", async () => {
    // Measured to settle as ?page=2 with the chip still on retail - the filter applied in state and gone from the URL.
    const { settled } = await loadAt("?category=retail&page=2");
    const params = new URLSearchParams(settled.split("?")[1] || "");
    expect(params.get("category"), `settled at ${settled}`).toBe("retail");
  });
});
