// @vitest-environment jsdom
// Sibling 3 of issue row 39. FitDiagnosticsModal did its own getProAccessStatus() read, started from
// false and fell back to false on a throw, so a paying user on a slow or failed read got the
// "Unlock Detailed Fit Analysis" paywall with a /pricing CTA. Only a definitive answer may show the
// analysis or the paywall; anything else renders a neutral state.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const billing = vi.hoisted(() => ({ getProAccessStatus: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => billing);
vi.mock("@/lib/tracker/storage", () => ({ addApplicationToTracker: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import FitDiagnosticsModal from "@/components/matcher/FitDiagnosticsModal";

const diagnostics = {
  score: 72,
  scoreGrade: "good" as const,
  matchedSkills: ["SQL"],
  missingSkills: ["Spark"],
  inferredSignals: [],
  whyYouFit: ["Analyst background"],
  gaps: ["No Spark"],
  jobRequiredSkills: ["SQL"],
  breakdown: { skillScore: 60, titleScore: 80, experienceScore: 70, remoteScore: 100, yearsOfExperience: 4 },
};

const candidate: any = {
  name: "Test Candidate",
  email: "t@example.invalid",
  phone: "",
  headline: "Analyst",
  summary: "",
  skills: ["SQL"],
  experience: [],
  education: [],
  certifications: [],
  updatedAt: new Date().toISOString(),
};

const job = { id: "fx-1", title: "Fixture Analyst", company: "Fixturecorp", location: "Bengaluru", apply_url: "https://example.invalid/apply" };

function renderModal() {
  return render(
    <FitDiagnosticsModal open onOpenChange={() => {}} diagnostics={diagnostics as any} candidate={candidate} job={job} />
  );
}

afterEach(() => cleanup());

describe("FitDiagnosticsModal states no plan it does not know", () => {
  it("a failed read shows the neutral state, not the paywall", async () => {
    billing.getProAccessStatus.mockRejectedValue(new Error("network"));
    renderModal();
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.queryByText("Unlock Detailed Fit Analysis & Skill Gaps")).toBeNull();
    expect(screen.queryByText("Unlock full fit analysis")).toBeNull();
  });

  it("a non-definitive answer shows the neutral state, not the paywall", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    renderModal();
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.queryByText("Unlock Detailed Fit Analysis & Skill Gaps")).toBeNull();
  });

  it("a definitive Free answer still shows the paywall", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    renderModal();
    await waitFor(() => expect(screen.getByText("Unlock Detailed Fit Analysis & Skill Gaps")).toBeTruthy());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a definitive Pro answer shows the analysis", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: true, isDefinitive: true, status: "active" });
    renderModal();
    await waitFor(() => expect(screen.queryByText("Unlock Detailed Fit Analysis & Skill Gaps")).toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByText(/72%/).length).toBeGreaterThan(0);
  });
});
