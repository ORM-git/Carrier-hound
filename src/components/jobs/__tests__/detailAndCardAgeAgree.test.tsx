// @vitest-environment jsdom
// Owner report, 11 Dec: the job card said "3 days ago" from the CM arrival while the detail view for the same job
// said "2 hours ago", because JobDetailView read job.postedAt || job.date and posted_at is re-dated by the adapters
// on every re-crawl. The requirement is that the two surfaces agree, so this test renders both for one job object
// and compares what each one says, rather than checking that a particular field was used.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "@/app/jobs/__tests__/jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("@/app/jobs/__tests__/jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("@/app/jobs/__tests__/jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("@/app/jobs/__tests__/jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("@/app/jobs/__tests__/jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("@/app/jobs/__tests__/jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("@/app/jobs/__tests__/jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("@/app/jobs/__tests__/jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("@/app/jobs/__tests__/jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));

import JobsPage from "@/app/jobs/page";
import JobDetailView from "@/components/jobs/JobDetailView";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

const USER = { id: "age-agreement-user", email: "fixture@example.invalid" };
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const noop = () => {};

const candidate: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "Data Analyst", summary: "", skills: ["SQL"],
  experience: [], education: [], certifications: [],
  confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};

beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); h.user = USER; h.isPro = true; });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

const cardAgeText = async (job: LiveJob): Promise<string | null> => {
  h.transport = async () => page([job], false, 1);
  window.history.replaceState(null, "", "/jobs");
  const view = render(<JobsPage />);
  await flush();
  const tag = screen.queryByTestId("job-card-posted-tag");
  const text = tag ? tag.textContent : null;
  view.unmount();
  return text;
};

const detailAgeTexts = (job: LiveJob): string[] => {
  render(
    <JobDetailView
      job={job}
      candidate={candidate}
      user={null}
      isPro={true}
      isSaved={false}
      onSave={noop}
      onApply={noop}
      onBack={noop}
    />,
  );
  // The desktop header keeps its separator inside the same span ("· 3 days ago"), so it is stripped here: what
  // this test compares is the age wording on each surface, not the punctuation around it.
  const texts = screen.queryAllByText(/^(?:·\s*)?(?:Just now|1 hour ago|\d+ hours ago|1 day ago|\d+ days ago|\d+ mo ago|Posted recently)$/)
    .map((el) => (el.textContent || "").replace(/^·\s*/, ""));
  cleanup();
  return texts;
};

describe("the card and the detail view agree on a job's age", () => {
  it("a stale posted_at over a real arrival: both surfaces read the arrival", async () => {
    // 72 hours old by arrival, re-dated to 2 hours ago by the crawl. Before the fix the card said "3 days ago"
    // and the detail view said "2 hours ago" for this same object.
    const job = { ...fixtureJob(1), postedAt: hoursAgo(2), date: hoursAgo(2), firstSeenAt: hoursAgo(72) } as LiveJob;

    const card = await cardAgeText(job);
    expect(card).toContain("3 days ago");

    const detail = detailAgeTexts(job);
    expect(detail.length).toBeGreaterThan(0);
    for (const text of detail) expect(text).toBe("3 days ago");
  });

  it("the other direction: a fresh arrival over an old posted_at agrees too", async () => {
    const job = { ...fixtureJob(1), postedAt: hoursAgo(120), date: hoursAgo(120), firstSeenAt: hoursAgo(2) } as LiveJob;

    const card = await cardAgeText(job);
    expect(card).toContain("2 hours ago");

    const detail = detailAgeTexts(job);
    expect(detail.length).toBeGreaterThan(0);
    for (const text of detail) expect(text).toBe("2 hours ago");
  });

  it("no arrival: both surfaces fall back to the feed date, so they still agree", async () => {
    // Superseded rule: with no arrival, neither surface claimed an age. That left the detail view rendering nothing
    // for a job whose feed date it has always shown, so main's header contract (an age label, and "Posted recently"
    // for a feed literal) went missing on rows without first_seen_at. The rule now is one fallback for both surfaces:
    // arrival where the row has one, the feed date where it does not. Agreement is the requirement, and it holds.
    const job = { ...fixtureJob(1), postedAt: hoursAgo(2), date: hoursAgo(2), firstSeenAt: null } as LiveJob;

    const card = await cardAgeText(job);
    expect(card).toContain("2 hours ago");

    const detail = detailAgeTexts(job);
    expect(detail.length).toBeGreaterThan(0);
    expect(detail.every((t) => t.includes("2 hours ago"))).toBe(true);
  });
});
