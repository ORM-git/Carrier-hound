// @vitest-environment jsdom
/**
 * One reader, one first tour (owner, 15 Dec).
 *
 * Measured on live: at 1440 a fresh post-onboarding reader was handed the legacy welcome ("Your job preferences are
 * ready") at 3s AND the post-onboarding demo at 4.5s, both on screen at once, the demo's anchor card behind the modal.
 * 390 never showed it, because the legacy welcome is desktop-only - the kind of thing that only shows up at the width
 * the owner does not use.
 *
 * These cases pin the rule: either the demo or the welcome, never both, and the losing one never starts late. The
 * bounded wait is what keeps a reader from getting neither.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { fixtureJob, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";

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
import { setFirstJobsMarker } from "@/lib/onboarding/firstJobsExperience";
import { markPostOnboardingDemoSeen } from "@/lib/demo/postOnboardingDemo";

const USER = "user-one-tour";
/** A little past POST_DEMO_DECISION_CEILING_MS, so a late second overlay has had its chance to appear. */
const PAST_THE_CEILING_MS = 3500;
const AFTER_CUTOFF = "2026-12-14T20:12:14.302Z";
const BEFORE_CUTOFF = "2026-12-14T18:16:00.000Z";

const SCORED = Array.from({ length: 6 }, (_, i) =>
  fixtureJob(i + 1, { id: `one-tour-${i + 1}`, matchScore: 99 } as unknown as Record<string, never>)
);

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

/**
 * `maskedFrom` is the demo window's edge: rows at or past it arrive the way the route sends the three beyond the
 * window - `comp_masked: true`, no place, no pay. The card must then show the same masking every other surface does,
 * rather than a company and title with the pay missing.
 */
function installFetch(onboardingCompletedAt: string | null, maskedFrom = Number.POSITIVE_INFINITY) {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/account/status")) {
      return jsonResponse({ onboardingCompleted: Boolean(onboardingCompletedAt), onboardingCompletedAt });
    }
    if (url.startsWith("/api/jobs/categories")) return jsonResponse({ categories: [] });
    // The demo's rows come from the demo routes (15 Dec): the tour used to draw them straight out of the feed, so this
    // stub could answer 404 for everything it did not care about. It cannot any more - a 404 on the mint is the real
    // "funnel is dark" answer, so the page correctly dropped the tour and this file went red. Answering the two routes
    // the way the server does is the fix; the assertion that an eligible reader gets the demo was right all along.
    if (url.startsWith("/api/jobs/demo/session")) {
      // The mint must carry the reader's own bearer token (15 Dec): without it the route answers as a guest, signs
      // only the ids the page sent and the tour runs over unscored feed rows.
      (globalThis as any).__demoMintAuth = init?.headers?.authorization ?? null;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const ids = Array.isArray(body?.ids) && body.ids.length ? body.ids : SCORED.map((job) => job.id);
      return jsonResponse({ token: "one-tour-token", ids });
    }
    if (url.startsWith("/api/jobs/demo")) {
      // The demo route's own field names: score, and logo (the card reads matchScore and logoUrl on every other row).
      return jsonResponse({
        jobs: SCORED.map((job, i) =>
          i >= maskedFrom
            ? { ...job, score: 99, logo: null, location: "", salary: "", comp_masked: true }
            : { ...job, score: 99, logo: `https://cdn.example.test/demo-${i + 1}.png`, comp_masked: false }
        ),
      });
    }
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
}

/** A signed-in reader at desktop width who is eligible for BOTH tours: the legacy welcome's marker is set as well. */
function signedInReader(onboardingCompletedAt: string | null, maskedFrom = Number.POSITIVE_INFINITY) {
  h.user = { id: USER, email: "one-tour@fixture.test" };
  h.desktop = true;
  h.isPro = false;
  h.proDefinitive = true;
  h.session = { access_token: "fixture-token" };
  h.transport = async () => page(SCORED, false, SCORED.length);
  setFirstJobsMarker(USER);
  installFetch(onboardingCompletedAt, maskedFrom);
}

const welcome = () => document.querySelector("[data-first-jobs-welcome]");
const tour = () => document.querySelector('[role="dialog"][aria-label="Guided Product Tour"]');

beforeAll(() => installBrowserStandIns());
beforeEach(() => {
  resetHarness();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("one reader, one first tour", () => {
  it("gives an eligible reader the demo, and the legacy welcome never opens", async () => {
    signedInReader(AFTER_CUTOFF);
    render(<JobsPage />);

    await waitFor(() => expect(tour()).toBeTruthy(), { timeout: 5000 });
    // A signed-in reader's demo mint carries the session token, so the route personalizes it instead of treating the
    // page as a guest and handing back only the ids it already had.
    expect((globalThis as any).__demoMintAuth).toBe("Bearer fixture-token");
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_CEILING_MS));
    expect(tour()).toBeTruthy();
    expect(welcome()).toBeNull();
  }, 20000);

  it("shows the demo's own score on the card, so the tour keeps its score step", async () => {
    // Measured on live 15 Dec (careermonke demo 1247): the demo read carried score 68.07 and 50 per row, readDemoRows
    // lifted it onto matchScore, and every card still said "Not scored yet" because the page handed the card a score
    // only on the GUEST demo path. The score anchor never appeared, so a five-step tour ran as "1 OF 4".
    signedInReader(AFTER_CUTOFF);
    render(<JobsPage />);

    await waitFor(() => expect(tour()).toBeTruthy(), { timeout: 5000 });
    // The card, not the function's return value: the bug was that the number reached one and not the other.
    await waitFor(() => expect(document.body.textContent).not.toContain("Not scored yet"), { timeout: 5000 });
    expect(document.body.textContent).toContain("99");
    expect(tour()!.textContent).toMatch(/1 of 5/i);
  }, 20000);

  it("hands the card the demo row's hosted logo, not a letter tile", async () => {
    // Measured on live 15 Dec (careermonke demo 1247, 1440): the demo's ten each carried a hosted logo and every card
    // drew its initial, because the demo route names the field "logo" and the card reads "logoUrl" - the same shape of
    // bug as the score. The card keeps reading one field; the demo row now carries it.
    signedInReader(AFTER_CUTOFF);
    render(<JobsPage />);

    await waitFor(() => expect(tour()).toBeTruthy(), { timeout: 5000 });
    const logos = Array.from(document.querySelectorAll('img[alt$="logo"]')) as HTMLImageElement[];
    expect(logos.length).toBeGreaterThan(0);
    expect(logos.some((img) => img.getAttribute("src")?.includes("cdn.example.test/demo-"))).toBe(true);
  }, 20000);

  it("keeps today's masking on the cards the demo window leaves masked", async () => {
    // Owner, 15 Dec: the top seven cards are fully open and the three beyond the window keep the masking every other
    // surface applies. Without the payload condition the tour's blanket unlock showed those three with company and
    // title and the pay hidden - the half-state he called out as not what he described.
    signedInReader(AFTER_CUTOFF, 4);
    render(<JobsPage />);

    await waitFor(() => expect(tour()).toBeTruthy(), { timeout: 5000 });
    const card = (id: string) => document.querySelector(`[data-job-id="${id}"]`) as HTMLElement | null;
    // Open rows: the company and the pay are on the card.
    await waitFor(() => expect(card("one-tour-1")?.textContent).toContain("Fixturecorp 1"), { timeout: 5000 });
    expect(card("one-tour-4")?.textContent).toContain("Fixturecorp 4");
    // Masked rows: the mask, and no pay.
    expect(card("one-tour-5")?.textContent).toContain("Verified Employer");
    expect(card("one-tour-5")?.textContent).not.toContain("Fixturecorp 5");
    expect(card("one-tour-6")?.textContent).toContain("Verified Employer");
  }, 20000);

  it("gives a reader who is not eligible the welcome, and the demo never starts", async () => {
    signedInReader(BEFORE_CUTOFF);
    render(<JobsPage />);

    await waitFor(() => expect(welcome()).toBeTruthy(), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, PAST_THE_CEILING_MS));
    expect(welcome()).toBeTruthy();
    expect(tour()).toBeNull();
  }, 20000);

  it("does not hand a reader who already had the demo the legacy welcome on their next visit", async () => {
    // Measured on live (97e58c67, 1440): the demo played and completed, and the very next load opened the welcome.
    signedInReader(AFTER_CUTOFF);
    markPostOnboardingDemoSeen(USER);
    render(<JobsPage />);

    await new Promise((resolve) => setTimeout(resolve, PAST_THE_CEILING_MS));
    expect(welcome()).toBeNull();
    expect(tour()).toBeNull();
  }, 20000);

  it("hands a reader whose status read never answers to the welcome, once the ceiling passes", async () => {
    signedInReader(AFTER_CUTOFF);
    // The status read never answers. Without the ceiling this reader waits forever, with the welcome shut, and gets
    // neither tour - the stuck-pending case.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/account/status")) return new Promise<Response>(() => {});
      if (url.startsWith("/api/jobs/categories")) return jsonResponse({ categories: [] });
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await waitFor(() => expect(welcome()).toBeTruthy(), { timeout: 8000 });
    expect(tour()).toBeNull();
  }, 20000);
});
