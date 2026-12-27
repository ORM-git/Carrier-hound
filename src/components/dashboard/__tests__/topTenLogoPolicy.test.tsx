// @vitest-environment jsdom
// Owner call, 12 Dec: the row-44 logo hide policy is gone from every surface, including this one. A ranked job
// with no employer logo source renders its letter block instead of being dropped, and a logo that fails to load
// does not change how many jobs the list holds. These tests fail if the hiding comes back here.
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

const job = (id: string, over: any = {}) => ({
  id, title: `Role ${id}`, company: `Co ${id}`, location: "Remote", date: new Date().toISOString(), postedAt: new Date().toISOString(),
  salary: "", category: "engineering", remote: true, country: "US", type: "full-time", directSource: true,
  applyUrl: `https://careers.${id}.invalid/1`, description: "FIXTURE", skills: [], companyDomain: `${id}.invalid`, ...over,
});
const noSource = { logoUrl: null, companyLogoUrl: null, companyDomain: null, applyUrl: "" };
const entry = (j: any) => ({ job: j, diagnostics: { score: 80 } });

const show = (isPro = true) =>
  render(<TopTenCompatibleJobs candidate={{ id: "cand" } as any} isPro={isPro} />);

beforeEach(() => {
  ranked.mockReset();
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Top 10 keeps every ranked job (owner call, 12 Dec)", () => {
  it("Pro: a ranked job with no logo source is shown, not dropped", async () => {
    ranked.mockResolvedValue([entry(job("a")), entry(job("b", noSource)), entry(job("c"))]);
    show();
    await waitFor(() => expect(screen.getByTestId("top10-row-a")).toBeTruthy());
    expect(screen.getByTestId("top10-row-b")).toBeTruthy();
    expect(screen.getByTestId("top10-row-c")).toBeTruthy();
  });

  it("Pro: the list is the ranked head, in rank order, with no overscan needed to refill hidden rows", async () => {
    const entries = [entry(job("h1", noSource)), entry(job("h2", noSource)), ...Array.from({ length: 11 }, (_, i) => entry(job(`k${i}`)))];
    ranked.mockResolvedValue(entries);
    show();
    await waitFor(() => expect(screen.getByTestId("top10-row-h1")).toBeTruthy());
    const ids = screen.queryAllByTestId(/^top10-row-/).map((el) => el.getAttribute("data-testid"));
    expect(ids.slice(0, 3)).toEqual(["top10-row-h1", "top10-row-h2", "top10-row-k0"]);
    expect(ids.length).toBe(10);
  });

  it("Pro: a logo that fails to load does not hide the card", async () => {
    ranked.mockResolvedValue([entry(job("a")), entry(job("c"))]);
    show();
    await waitFor(() => expect(screen.getByTestId("top10-row-a")).toBeTruthy());
    const img = screen.getByTestId("top10-row-a").querySelector("img");
    if (img) act(() => { fireEvent.error(img); });
    expect(screen.getByTestId("top10-row-a")).toBeTruthy();
    expect(screen.getByTestId("top10-row-c")).toBeTruthy();
  });

  it("non-Pro: unchanged, every ranked job is shown", async () => {
    ranked.mockResolvedValue([entry(job("a")), entry(job("b", noSource))]);
    show(false);
    await waitFor(() => expect(screen.getByTestId("top10-row-a")).toBeTruthy());
    expect(screen.getByTestId("top10-row-b")).toBeTruthy();
  });
});
