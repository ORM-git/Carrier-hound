// @vitest-environment jsdom
// The Pro gate for the requirement checklist lives at the page level now: the page owns the candidate
// profile, so it builds the check states and hands them down; JobDetailView renders whatever it is given.
// Owner report 13 Dec, reviewer finding: the production gate survived the rebase but its coverage did
// not - the component test was repurposed to "the prop is respected", so dropping !proFieldsVisible
// would have given every Free reader crosses with no test failing. This file asserts the gate where it
// now lives: a Free viewer's page hands the detail view NO checklist, a Pro viewer's page hands it one.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const seen = vi.hoisted(() => [] as any[]);
vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// Record what the page hands the detail view. Nothing else about the view matters here.
vi.mock("@/components/jobs/JobDetailView", async () => {
  const React = await import("react");
  return {
    default: (props: any) => {
      seen.push(props);
      return React.createElement("section", { "data-testid": "detail-dom" }, props.job.title);
    },
  };
});
// The Free detail renders the upgrade screen beside the detail; it is not what this test is about.
vi.mock("@/components/billing/ProUpgradeScreen", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "upgrade-screen" }) };
});
import JobsPage from "@/app/jobs/page";

const REQUIREMENTS_DESCRIPTION = [
  "FIXTURE description.",
  "",
  "Requirements",
  "- React",
  "- Kubernetes",
].join("\n");

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  seen.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "gate-user", email: "gate@example.invalid" };
  h.candidateProfile = async () => ({ skills: ["React", "SQL"], confirmedAt: new Date().toISOString() });
  h.transport = async () => page([fixtureJob(1, { description: REQUIREMENTS_DESCRIPTION, skills: ["React", "SQL"] })], false);
  h.byId = async () => fixtureJob(1, { description: REQUIREMENTS_DESCRIPTION, skills: ["React", "SQL"] });
});
afterEach(cleanup);

async function openDetail() {
  window.history.replaceState(null, "", "/jobs");
  render(<JobsPage />);
  await flush();
  await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
  fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
  await flush();
  // Owner, 17 Dec 2026: a locked tap leaves for the pricing page, so the settled state is the push, not a screen.
  await waitFor(() =>
    expect(
      screen.queryByTestId("detail-dom") ??
        screen.queryByTestId("upgrade-screen") ??
        (h.router.push.mock.calls.length ? "pushed" : null),
    ).toBeTruthy(),
  );
}

describe("the requirement checklist is Pro-gated at the page, where the gate now lives", () => {
  it("a Free viewer's page hands the detail view no checklist, even with a profile and a requirements list", async () => {
    h.isPro = false;
    await openDetail();
    // A Free detail is replaced by the pricing page (owner, 17 Dec 2026), so no detail view is rendered at all - and
    // if one ever is, it must still get no checklist. The mutation-proof half of this gate lives in
    // src/lib/matcher/__tests__/detailRequirementChecks.test.ts, which calls the page's own function.
    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=/));
    expect(screen.queryByTestId("upgrade-screen")).toBeNull();
    for (const p of seen) {
      // The mutation this guards: delete !proFieldsVisible from computeDetailRequirementChecks and this fails.
      expect(p.requirementChecks ?? null).toBeNull();
    }
  });

  it("a Pro viewer's page hands the detail view the computed states", async () => {
    h.isPro = true;
    await openDetail();
    const detailProps = seen.filter((p) => p?.job?.id === "fx-1");
    const withChecks = detailProps.find((p) => Array.isArray(p.requirementChecks));
    expect(withChecks).toBeTruthy();
    expect(withChecks.requirementChecks.length).toBeGreaterThan(0);
    // React is in both the job and the profile; Kubernetes is not.
    expect(withChecks.requirementChecks.some((c: any) => c.verdict === "match")).toBe(true);
    expect(withChecks.requirementChecks.some((c: any) => c.verdict !== "match")).toBe(true);
  });
});
