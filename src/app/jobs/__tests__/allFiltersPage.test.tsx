// @vitest-environment jsdom
// Multi-select Job Type / Work Model on the real /jobs page (FIXTURE transport): the request the page makes
// (remoteOnly must only accompany a Remote-only selection) and the cards it shows after its secondary filter.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

// Card types as the API emits them (raw job_type; internship -> "Internship").
const JOBS = [
  fixtureJob(1, { type: "full-time", remote: true, location: "Remote" }),
  fixtureJob(2, { type: "contract", remote: false, location: "Austin, TX (Hybrid)", remoteScope: "hybrid" }),
  fixtureJob(3, { type: "part-time", remote: false, location: "Austin, TX" }),
  fixtureJob(4, { type: "Full_Time", remote: false, location: "Pune", remoteScope: "hybrid" }),
  fixtureJob(5, { type: "contractor", remote: true, location: "Remote - US" }),
];
const visible = () =>
  Array.from(new Set(screen.queryAllByRole("heading", { level: 2 }).map((el) => el.textContent?.trim()).filter((t) => t?.startsWith("Fixture Analyst"))))
    .map((t) => Number(t!.replace("Fixture Analyst ", "")))
    .sort();
const last = () => h.calls[h.calls.length - 1];

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await flush();
  return view;
}
async function chooseWorkModel(labels: string[]) {
  fireEvent.click(screen.getByRole("button", { name: /^Work model filter:/ }));
  const dialog = screen.getByRole("dialog", { name: "Filter by Work Model" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
  for (const l of labels) fireEvent.click(within(dialog).getByLabelText(l));
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  // Paid account: the Company box is paid-only (COMPANY_FILTER_REQUIRES_PRO), and this test is about draft vs.
  // request, not about the paywall. The Free side of the gate has its own case below.
  h.isPro = true;
  h.proDefinitive = true;
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the All Filters drawer and the saved country", () => {
  // Owner report, 12 Dec: the drawer opened with no country selected while the feed was narrowed by the saved
  // country, and Confirm wrote that emptiness back - so applying a search filter silently cleared a saved
  // preference. The drawer's own suite pins the seed; this one pins the PAGE passing it, which nothing did:
  // deleting the savedFallback line from page.tsx left every drawer test green.
  const savedIndia = {
    roles: [],
    categories: [],
    employmentTypes: [],
    locations: [],
    remotePreference: "any",
    country: "India",
    countryCode: "IN",
    dailyDigestOptIn: false,
    onboardingCompleted: true,
    updatedAt: "2026-12-12T00:00:00.000Z",
  };

  it("opens on the saved country and Confirm keeps it instead of writing an empty one back", async () => {
    h.user = { id: "u-1", email: "reader@example.com" };
    h.prefs = savedIndia;
    await mount("/jobs");
    fireEvent.click(screen.getByRole("button", { name: "Open all filters drawer" }));
    const dialog = screen.getByRole("dialog", { name: "All Filters" });
    // Asserts the RENDERED control: the chip exists only when the drawer's draft holds the country.
    expect(within(dialog).getByText("Country: IN")).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Confirm"));
    await flush();
    // Read from the address bar, not from the router: a search-param change on this page is a history write (owner,
    // 24 Dec - the address must move on the click, not when the answer lands), so a cell that watched router.replace
    // would be pinning a mechanism the page no longer uses.
    expect(window.location.search).toContain("country=IN");
    expect(h.router.replace).not.toHaveBeenCalled();
  });
});

describe("independent AllFilters page integration", () => {
  it("draft does not request before Confirm, Escape cancels, Confirm updates real page transport and reset clears", async () => {
    await mount("/jobs");
    const before=h.calls.length;
    fireEvent.click(screen.getByRole("button", {name:"Open all filters drawer"}));
    let dialog=screen.getByRole("dialog", {name:"All Filters"});
    fireEvent.change(within(dialog).getByLabelText("Company"), {target:{value:"example"}});
    await flush();
    expect(h.calls.length).toBe(before);
    fireEvent.keyDown(document,{key:"Escape"});
    expect(screen.queryByRole("dialog",{name:"All Filters"})).toBeNull();
    expect(h.calls.length).toBe(before);
    fireEvent.click(screen.getByRole("button", {name:"Open all filters drawer"}));
    dialog=screen.getByRole("dialog", {name:"All Filters"});
    expect(within(dialog).getByLabelText("Company")).toHaveValue("");
    fireEvent.change(within(dialog).getByLabelText("Company"), {target:{value:"example"}});
    fireEvent.click(within(dialog).getByRole("button",{name:"Confirm"}));
    await flush();
    expect(last().company).toBe("example");
    fireEvent.click(screen.getByRole("button", {name:"Open all filters drawer"}));
    dialog=screen.getByRole("dialog", {name:"All Filters"});
    fireEvent.click(within(dialog).getByRole("button",{name:"Reset All"}));
    fireEvent.click(within(dialog).getByRole("button",{name:"Confirm"}));
    await flush();
    expect(last().company).toBe("");
  });

  it("free: the All Filters button is a locked control that goes to the pricing page, and no filter is sent", async () => {
    // Owner, 14 Dec: every filter except category is locked for a Free reader, and the All Filters drawer is a Pro
    // surface, so its trigger is a lock rather than a door. A locked control that ignored the tap was the bug.
    // Owner, 17 Dec 2026: the lock now sends the reader to the pricing page instead of drawing a paywall over the feed.
    h.isPro = false;
    h.proDefinitive = true;
    await mount("/jobs");
    const before = h.calls.length;
    const all = screen.getByRole("button", { name: "All filters: Pro feature" }) as HTMLButtonElement;
    expect(all.disabled).toBe(false);
    fireEvent.click(all);
    await flush();
    expect(screen.queryByRole("dialog", { name: "All Filters" })).toBeNull();
    expect(h.router.push).toHaveBeenCalledWith("/pricing?next=%2Fjobs");
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
    // The tap went to the pricing page and changed no filter: the feed was not re-requested.
    expect(h.calls.length).toBe(before);
    expect(last().company ?? "").toBe("");
  });
});
