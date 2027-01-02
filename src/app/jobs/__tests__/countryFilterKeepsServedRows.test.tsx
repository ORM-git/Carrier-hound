// @vitest-environment jsdom
// The page filters the served rows by country with the server's own rule (2 Jan 2027). The route admits a remote row
// with no country for every country (rule of 9 Dec), and the page's old rule needed the country's code or name in the
// row, so it dropped exactly the rows the server had deliberately served: /jobs?country=PL was answered with 6 rows
// and drew 2 cards (local, main). This cell reads the cards the page actually draws.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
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
vi.mock("@/components/billing/ProUpgradeScreen", () => ({ default: () => <div data-testid="upgrade" /> }));

import JobsPage from "@/app/jobs/page";

const settle = () =>
  waitFor(() => expect(document.body.textContent).not.toContain("Loading Positions..."), { timeout: 10000 });

const cards = () => document.querySelectorAll('[data-testid="job-card"]');

/** A remote row that names no country at all, which is the row the route serves for every country. */
const remoteNoCountry = (i: number) =>
  fixtureJob(i, { location: "Remote", country: "", remote: true, type: "full-time" });

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => cleanup());

describe("the country filter on the page", () => {
  it("draws the remote rows with no country that the server served for the picked country", async () => {
    window.history.replaceState(null, "", "/jobs?country=PL");
    h.transport = async () =>
      page(
        [
          fixtureJob(1, { location: "Warsaw, Poland", country: "PL" }),
          fixtureJob(2, { location: "Kraków, Poland", country: "PL" }),
          remoteNoCountry(3),
          remoteNoCountry(4),
          remoteNoCountry(5),
          remoteNoCountry(6),
          // A row restricted to another country stays hidden: the same rule refuses it, so this cell proves the rule
          // is read and not bypassed.
          fixtureJob(7, { location: "Remote - US", country: "", remote: true }),
        ],
        false,
        7
      );

    render(<JobsPage />);
    await flush();
    await settle();
    await waitFor(() => expect(cards().length).toBeGreaterThan(0), { timeout: 10000 });

    const ids = [...cards()].map((card) => card.getAttribute("data-job-id"));
    // Sentinels: the fixture served the rows this cell is about, so a page that drew nothing cannot pass.
    expect(ids).toEqual(expect.arrayContaining(["fx-1", "fx-2", "fx-3", "fx-4", "fx-5", "fx-6"]));
    expect(ids).not.toContain("fx-7");
    expect(ids.length).toBe(6);
  }, 30000);

  it("reads a locked row's country when its location is blank", async () => {
    window.history.replaceState(null, "", "/jobs?country=PL");
    h.transport = async () =>
      page(
        [
          // A locked row is served with no location, so its country field is the only evidence the page has.
          fixtureJob(11, { location: "", country: "PL", comp_masked: true }),
          fixtureJob(12, { location: "", country: "US", comp_masked: true }),
        ],
        false,
        2
      );

    render(<JobsPage />);
    await flush();
    await settle();
    await waitFor(() => expect(cards().length).toBeGreaterThan(0), { timeout: 10000 });

    const ids = [...cards()].map((card) => card.getAttribute("data-job-id"));
    expect(ids).toContain("fx-11");
    expect(ids).not.toContain("fx-12");
    expect(ids.length).toBe(1);
  }, 30000);
});
