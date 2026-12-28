// @vitest-environment jsdom
/**
 * Row 120: the feed answers a request that names no floor with the SAVED one, so Min Salary has to show the saved one
 * too. savedSalaryFloorVisible holds the plain load; these are three ways round it. Back to an address with no floor is
 * a fourth, held for the owner's decision and not covered here. Every cell reads the words, the thumb and the request.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const floor = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/lib/jobs/salaryFloorSave", () => ({ saveSalaryFloorLater: floor.save }));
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

const saved = (minSalary: number | undefined, updatedAt: string) => ({ minSalary, salaryCurrency: "INR", countryCode: "IN", updatedAt }) as any;
const settle = async () => {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  await act(async () => { await flush(); });
};
async function mount(url = "/jobs") {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await settle();
}
const openControl = async () => { fireEvent.click(screen.getByLabelText(/^Min Salary filter:/)); await settle(); };
const panel = () => within(screen.getByRole("dialog", { name: "Filter by Minimum Salary" }));
const thumb = () => panel().getByLabelText("Minimum annual salary") as HTMLInputElement;
/** The floor the last request is answered with: the one it names, else the saved row it carries. */
const requested = () => { const last = h.calls[h.calls.length - 1]; return String(last.salaryMin || last.preferences?.minSalary || ""); };
const shows = (words: string, value: string) => {
  expect(panel().getByText(words)).toBeTruthy();
  expect(thumb().value).toBe(value || "0");
  expect(requested()).toBe(value);
};
const saveInTheSheet = async (next: any) => {
  h.prefs = next;
  await act(async () => { window.dispatchEvent(new Event("careermonke_preferences_updated")); });
  await settle();
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  floor.save.mockReset();
  localStorage.clear();
  h.desktop = true;
  h.isPro = true;
  h.user = { id: "saved-floor-user", email: "fixture@example.invalid" };
  h.prefs = saved(800000, "1");
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/jobs");
});

describe("row 120: Min Salary shows the saved floor that filters the feed", () => {
  it("a control opened before the saved floor arrives shows it when it does, and Confirm keeps it", async () => {
    let answer: (prefs: any) => void = () => {};
    h.prefsRead = () => new Promise((resolve) => { answer = resolve; });
    await mount();
    await openControl();
    await act(async () => { answer(saved(800000, "1")); });
    await settle();
    shows("₹8L+/year", "800000");
    fireEvent.click(panel().getByText("Confirm"));
    await settle();
    expect(floor.save.mock.calls.map(([input]) => input.rawMin)).toEqual(["800000"]);
  });

  it("a floor the reader picks before the saved one arrives stays in the open control", async () => {
    let answer: (prefs: any) => void = () => {};
    h.prefsRead = () => new Promise((resolve) => { answer = resolve; });
    await mount();
    await openControl();
    fireEvent.change(thumb(), { target: { value: "1500000" } });
    await act(async () => { answer(saved(800000, "1")); });
    await settle();
    expect(thumb().value).toBe("1500000");
  });

  it("a floor saved during the visit is shown, then changed, then gone, with one request each", async () => {
    h.prefs = saved(undefined, "0");
    await mount();
    await saveInTheSheet(saved(800000, "1"));
    await openControl();
    shows("₹8L+/year", "800000");
    await openControl(); // closes it
    await saveInTheSheet(saved(1200000, "2"));
    await openControl();
    shows("₹12L+/year", "1200000");
    await openControl();
    await saveInTheSheet(saved(undefined, "3"));
    await openControl();
    shows("Any salary", "");
    expect(h.calls.length).toBe(4);
  });

  it("a suggested search keeps the saved floor in the control, because it still filters the rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: any) => new Response(JSON.stringify(String(url).includes("suggested-searches") ? { suggestions: [{ name: "Data roles", category: "data" }] } : {}))));
    await mount();
    fireEvent.click(await screen.findByText("Data roles"));
    await settle();
    await openControl();
    shows("₹8L+/year", "800000");
  });
});

/**
 * What the browser sends to the server: the real request builder runs, and only the network is a stand-in. A delay makes
 * each request leave that much later, as on a slow machine; a request the page replaces before then never leaves.
 */
function watchTheWire(leavesAfterMs = 0) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: any) => {
    const url = new URL(String(input), "https://site.invalid");
    if (/^\/api\/jobs\/(recommended|search)$/.test(url.pathname)) {
      const floorSent = url.searchParams.get("salaryMin") ?? url.searchParams.get("minSalary") ?? "no floor";
      sent.push(`${url.pathname} ${floorSent} ${url.searchParams.get("salaryMinCurrency") ?? ""}`.trim());
    }
    return new Response(JSON.stringify({ jobs: [fixtureJob(1)], totalCount: 1, hasNextPage: false, nextCursor: null }));
  }));
  h.transport = async (options: any) => {
    if (leavesAfterMs) await new Promise((resolve) => setTimeout(resolve, leavesAfterMs));
    const service = await vi.importActual<typeof import("@/lib/jobs/service")>("@/lib/jobs/service");
    return service.getLiveJobs(options);
  };
  return sent;
}

const OPENING = "/api/jobs/recommended 800000 INR";
const CHANGED = "/api/jobs/recommended 1200000 INR";
const REMOVED = "/api/jobs/recommended no floor";

/** Waits until `count` requests like this one have left the page, and gives up after two seconds. */
async function untilSent(sent: string[], request: string, count = 1) {
  const deadline = Date.now() + 2000;
  while (sent.filter((line) => line === request).length < count) {
    if (Date.now() > deadline) throw new Error(`waited 2 seconds for ${count} of "${request}", but only these left: ${JSON.stringify(sent)}`);
    await act(async () => { await flush(); });
  }
}

/** The order claim: the change was sent, and the request with no floor is the last one. */
function expectChangedThenRemoved(sent: string[]) {
  expect(sent).toContain(CHANGED);
  expect(sent[sent.length - 1], "the last request names no floor").toBe(REMOVED);
}

describe("row 120: the accepted change to the request (27 Dec 2026)", () => {
  // 120 is longer than the settles in a save, so a settle() cannot stand in for the wait there.
  it.each([20, 120])("a floor changed in the sheet, then removed, is what the next request sends, without a reload, when requests leave %i ms late", async (late) => {
    const sent = watchTheWire(late);
    await mount();
    await untilSent(sent, OPENING);
    await fetch("/api/jobs/search?salaryMin=1"); // a request this cell is not about: it must not matter here
    await saveInTheSheet(saved(1200000, "2"));
    await untilSent(sent, CHANGED);
    await saveInTheSheet(saved(undefined, "3"));
    await untilSent(sent, REMOVED);
    expectChangedThenRemoved(sent);
    expect(floor.save).not.toHaveBeenCalled();
  });

  it("the order check fails when the floor is removed first and changed after", async () => {
    const sent = watchTheWire();
    await mount();
    await untilSent(sent, OPENING);
    await saveInTheSheet(saved(undefined, "2"));
    await untilSent(sent, REMOVED);
    await saveInTheSheet(saved(1200000, "3"));
    await untilSent(sent, CHANGED);
    expect(() => expectChangedThenRemoved(sent)).toThrow("the last request names no floor");
  });

  it("the wait for a request ends, and names the count it waited for", async () => {
    await expect(untilSent([CHANGED], CHANGED, 2)).rejects.toThrow(`waited 2 seconds for 2 of "${CHANGED}"`);
  });
});

describe("row 120: what does not change", () => {
  it("the plain load shows the saved floor and sends it by name, once", async () => {
    await mount();
    await openControl();
    shows("₹8L+/year", "800000");
    expect(h.calls.map((call) => [call.salaryMin, call.salaryCurrency])).toEqual([["800000", "INR"]]);
  });

  it("a reader with no saved floor sees Any salary at 0", async () => {
    h.prefs = saved(undefined, "0");
    await mount();
    await openControl();
    shows("Any salary", "");
  });

  it("the reader's own floor wins over a changed saved one, and moving the thumb changes the request", async () => {
    await mount("/jobs?salaryMin=250000");
    await saveInTheSheet(saved(1200000, "2"));
    await openControl();
    shows("₹2.5L+/year", "250000");
    fireEvent.change(thumb(), { target: { value: "2000000" } });
    fireEvent.click(panel().getByText("Confirm"));
    await settle();
    expect(requested()).toBe("2000000");
  });
});
