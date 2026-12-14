// @vitest-environment jsdom
// G31 from the error-state enumeration: the company panel's settle was wired and uncovered. A company read that never
// answers left the panel saying "Loading company jobs…" for ever; the settle is what turns that into the unavailable
// sentence the panel already owns. Delete the settle and this case goes back to waiting.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobDetailView from "../JobDetailView";
import type { LiveJob } from "@/lib/jobs/service";
import { SETTLE_BOUND_MS } from "@/lib/jobs/feedBootstrapGate";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const baseJob = (): LiveJob => ({
  id: "job-current", title: "Product Engineer", company: "Acme Corp", companyId: "company-1", company_id: "company-1",
  location: "Remote US", date: "1d ago", salary: "", category: "engineering", remote: true, country: "US", type: "Full-time",
  directSource: true, applyUrl: "https://jobs.example/apply", description: "Job description long enough to render.",
  companyProfile: {
    companyId: "company-1",
    facts: {},
    leadership: [],
    news: [],
    jobs: { status: "ready", jobs: [] },
    freshness: "stale",
  },
});

function renderDetail(onLoadCompanyProfile: () => Promise<void>) {
  return render(
    <JobDetailView
      job={baseJob()}
      candidate={null}
      user={null}
      isPro
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onBack={() => {}}
      onLoadCompanyProfile={onLoadCompanyProfile}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window, "scrollTo", { configurable: true, value: () => {} });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the company panel when its read never answers", () => {
  it("keeps saying it is loading, then settles on the unavailable sentence", async () => {
    // A read that never settles: the panel must stop claiming a check is in progress.
    renderDetail(() => new Promise<void>(() => {}));
    fireEvent.click(screen.getAllByRole("button", { name: "Company" })[0]);
    await act(async () => { await Promise.resolve(); });

    const panel = screen.getByTestId("company-other-jobs");
    expect(panel.textContent).toMatch(/Loading company jobs/);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLE_BOUND_MS + 100);
    });

    expect(screen.getByTestId("company-other-jobs").textContent).not.toMatch(/Loading company jobs/);
    expect(screen.getByTestId("company-jobs-unavailable").textContent).toMatch(/Company jobs are unavailable right now/);
  });

  it("does not settle a read that answered", async () => {
    renderDetail(async () => {});
    fireEvent.click(screen.getAllByRole("button", { name: "Company" })[0]);
    await act(async () => { await Promise.resolve(); });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SETTLE_BOUND_MS + 100);
    });

    expect(screen.queryByTestId("company-jobs-unavailable")).toBeNull();
    expect(screen.getByTestId("company-other-jobs").textContent).toMatch(/No other open jobs found/);
  });
});
