/**
 * The card's label comes from the taxonomy section, never from the legacy `category`.
 *
 * Live, 24 Dec 2026: a Healthcare feed showed "Senior European Regulatory Affairs Manager" with a pill reading
 * "QA Testing". The pill was `getCompanyTagPills(job.category)` - the legacy 23-value column, split on `·` or `,` and
 * title-cased - and `jobFunctionCategory` was never set on a row at all, so the mobile line always fell through to it
 * too. This pins the replacement: one label from the section, nothing when the section is null.
 *
 * The rows are plain objects, no postings or board data.
 */
// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { poolSelectColumns } from "@/lib/jobs/poolSelect";
import { fixtureJob, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe('the card label rides on the row', () => {
  it('selects the section on every service-key read, filtered or not', () => {
    const plain = poolSelectColumns({
      hasServiceKey: true, hasResume: true, leanScoringInputsOn: true, isPro: true,
      hasPreferredSkills: false, needsSkillsForExclusion: false, jobFunctionActive: false,
    });
    expect(plain).toContain('job_function_section');

    const filtered = poolSelectColumns({
      hasServiceKey: true, hasResume: true, leanScoringInputsOn: true, isPro: true,
      hasPreferredSkills: false, needsSkillsForExclusion: false, jobFunctionActive: true,
    });
    expect(filtered).toContain('job_function_section');
    // Both taxonomy columns now ride unconditionally: the label chain is section -> taxonomy category -> nothing, and
    // the category lifts the labelled share from 54.4% to 66.8%. The old conditional rule predates the card reading it.
    expect(plain).toContain('category_source');
    expect(filtered).toContain('category_source');
    expect(plain).toContain('job_function_category');
    expect(filtered).toContain('job_function_category');
  });

  it('does not select it for a reader with no service key', () => {
    const guest = poolSelectColumns({
      hasServiceKey: false, hasResume: false, leanScoringInputsOn: false, isPro: false,
      hasPreferredSkills: false, needsSkillsForExclusion: false, jobFunctionActive: false,
    });
    expect(guest).not.toContain('job_function_section');
    expect(guest).not.toContain('category_source');
  });

  it("uses the AI label only for a rules classification on both layouts", async () => {
    resetHarness();
    installBrowserStandIns();
    h.user = { id: "u-1", email: "reader@example.com" };
    h.session = { access_token: "token" };
    window.history.replaceState(null, "", "/jobs?category=ai");
    const row = { category: "ai", jobFunctionSection: null, jobFunctionCategory: "Software/Internet/AI" };
    h.transport = async () => page([
      fixtureJob(1, { ...row, categorySource: "rules" }),
      fixtureJob(2, { ...row, categorySource: null }),
    ], false);

    render(<JobsPage />);
    for (const id of ["job-card-category-pills", "mobile-card-category"]) {
      const labels = await screen.findAllByTestId(id);
      const forJob = (jobId: string) => labels
        .filter((label) => label.closest("[data-job-id]")?.getAttribute("data-job-id") === jobId)
        .map((label) => label.textContent);
      expect(forJob("fx-1")).toEqual(["AI & Machine Learning"]);
      expect(forJob("fx-2")).toEqual(["Software/Internet/AI"]);
    }
  });
});
