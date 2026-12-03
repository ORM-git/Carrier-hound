// @vitest-environment jsdom
// Row 44 rollout: the dashboard Top 10 feed applies the settled logo hide policy (Pro surface): ranked jobs with
// no employer logo source are never shown, the list refills from a bounded overscan, and a logo that fails to
// load hides its card until the shared failed-image TTL passes.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ranked = vi.fn();
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a> }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/jobs/service", () => ({
  getTopRankedJobsForCandidate: (...a: any[]) => ranked(...a),
  getLiveJobs: vi.fn(async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null })),
}));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: vi.fn(async () => []),
  addApplicationToTracker: vi.fn(),
  removeApplicationFromTracker: vi.fn(),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/api/stats", () => ({ useLiveStats: () => ({ totalJobs: 852 }) }));

import TopTenCompatibleJobs from "../TopTenCompatibleJobs";
import { FAILED_LOGO_TTL_MS } from "@/components/CompanyLogo";

let n = 0;
const job = (id: string, over: any = {}) => ({
  id, title: `Role ${id}`, company: `Co ${id}`, location: "Remote", date: new Date().toISOString(), postedAt: new Date().toISOString(),
  salary: "", category: "engineering", remote: true, country: "US", type: "full-time", directSource: true,
  applyUrl: `https://careers.${id}.invalid/1`, description: "FIXTURE", skills: [], companyDomain: `${id}.invalid`, ...over,
});
const noSource = { logoUrl: null, companyLogoUrl: null, companyDomain: null };
const entry = (j: any) => ({ job: j, diagnostics: { score: 80 } });

const show = (isPro = true) =>
  render(<TopTenCompatibleJobs candidate={{ id: "cand" } as any} isPro={isPro} />);

beforeEach(() => {
  n = 0;
  ranked.mockReset();
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Top 10 logo hide policy (row 44 rollout)", () => {
  it("Pro: ranked jobs with no logo source are never shown; logoed jobs are", async () => {
    ranked.mockResolvedValue([entry(job("a")), entry(job("b", noSource)), entry(job("c"))]);
    show();
    await waitFor(() => expect(screen.getByTestId("top10-row-a")).toBeTruthy());
    expect(screen.queryByTestId("top10-row-b")).toBeNull();
    expect(screen.getByTestId("top10-row-c")).toBeTruthy();
  });

  it("Pro: a bounded overscan refills the list past hidden jobs (no count is invented)", async () => {
    // Two no-source jobs in the ranked head: a plain top-10 fetch would render 8 rows, the overscan still fills 10.
    const entries = [entry(job("h1", noSource)), entry(job("h2", noSource)), ...Array.from({ length: 11 }, (_, i) => entry(job(`k${i}`)))];
    ranked.mockResolvedValue(entries);
    show();
    await waitFor(() => expect(screen.getByTestId("top10-row-k9")).toBeTruthy());
    expect(screen.queryAllByTestId(/^top10-row-/).length).toBe(10);
    expect(screen.queryByTestId("top10-row-h1")).toBeNull();
    expect(screen.queryByTestId("top10-row-h2")).toBeNull();
    expect(ranked.mock.calls[0][1]).toBe(25);
  });

  it("Pro: a logo that fails to load hides its card until the failed-image TTL passes", async () => {
    vi.useFakeTimers();
    try {
      ranked.mockResolvedValue([entry(job("a")), entry(job("c"))]);
      show();
      await act(async () => {});
      expect(screen.getByTestId("top10-row-a")).toBeTruthy();
      act(() => {
        fireEvent.error(screen.getByTestId("top10-row-a").querySelector("img")!);
      });
      expect(screen.queryByTestId("top10-row-a")).toBeNull();
      expect(screen.getByTestId("top10-row-c")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(FAILED_LOGO_TTL_MS + 1000);
      });
      expect(screen.getByTestId("top10-row-a")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("non-Pro: no filtering is applied (employer is never shown there)", async () => {
    ranked.mockResolvedValue([entry(job("a")), entry(job("b", noSource))]);
    show(false);
    await waitFor(() => expect(screen.getByTestId("top10-row-a")).toBeTruthy());
    expect(screen.getByTestId("top10-row-b")).toBeTruthy();
  });
});
