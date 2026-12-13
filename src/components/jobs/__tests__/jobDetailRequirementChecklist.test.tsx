// @vitest-environment jsdom
// Requirement tick-cross list (owner, 13 Dec): each requirement in the posting is ticked when the resume covers the
// skills it names and crossed when it does not, so the score has visible reasons. Pro only - a Free response has
// skills stripped server-side, so a tick list there would cross every requirement and read as "you match nothing".
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

import JobDetailView from "@/components/jobs/JobDetailView";
import { buildRequirementChecklist } from "@/lib/matcher/requirementChecklist";

const job: LiveJob = {
  id: "job-req-1",
  title: "Data Analyst",
  company: "Fixture Analytics",
  location: "Remote UK",
  date: "",
  postedAt: "",
  salary: "",
  category: "data",
  remote: true,
  country: "GB",
  type: "Full-time",
  directSource: true,
  applyUrl: "https://boards.greenhouse.io/fixture/jobs/1",
  skills: ["SQL", "Python", "Tableau"],
  description: [
    "About the role",
    "We build dashboards for the business.",
    "",
    "Requirements",
    "- Strong SQL and Python",
    "- Tableau experience",
    "- Proven leadership of distributed teams",
    "",
  ].join("\n"),
};

const candidate: CandidateProfile = {
  name: "A",
  email: "",
  phone: "",
  headline: "Data Analyst",
  summary: "",
  skills: ["SQL", "Python"],
  experience: [{ id: "e1", company: "X", role: "Data Analyst", startDate: "2019-01", endDate: "2025-01", bullets: [] }],
  education: [],
  certifications: [],
  confirmedAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
};

/**
 * The states are computed where the candidate profile lives and passed in; the view never reads `candidate.skills`
 * (scripts/test-jobs-list-detail.ts enforces that, and this file now pins it in the component suite too).
 */
function show(props: { isPro: boolean; candidate?: CandidateProfile | null; withStates?: boolean }) {
  const profile = props.candidate === undefined ? candidate : props.candidate;
  const checks =
    props.withStates === false || !profile?.skills?.length
      ? null
      : buildRequirementChecklist(["Strong SQL and Python", "Tableau experience", "Proven leadership of distributed teams"], job.skills ?? [], profile.skills);
  return render(
    <JobDetailView
      job={job}
      candidate={profile}
      user={null}
      isPro={props.isPro}
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onBack={() => {}}
      requirementChecks={checks}
    />
  );
}

const verdicts = () =>
  Array.from(document.querySelectorAll('[data-testid="job-requirement"]')).map((el) => el.getAttribute("data-verdict"));

afterEach(() => cleanup());

describe("requirement tick-cross list", () => {
  it("ticks what the resume covers and crosses what it does not, and leaves the unchecked ones neutral", () => {
    show({ isPro: true });
    const found = verdicts();
    expect(found.length).toBeGreaterThanOrEqual(3);
    // "Strong SQL and Python" - both on the resume.
    expect(found[0]).toBe("match");
    // "Tableau experience" - the posting declares Tableau and the resume does not have it.
    expect(found[1]).toBe("gap");
    // "Proven leadership" names no skill the posting declared, so it is not judged either way.
    expect(found[2]).toBe("unknown");
  });

  it("shows the crossed requirement as a cross and the ticked one as a tick", () => {
    show({ isPro: true });
    const rows = Array.from(document.querySelectorAll('[data-testid="job-requirement"]'));
    expect(rows[0].textContent).toContain("✓");
    expect(rows[1].textContent).toContain("✗");
    expect(rows[2].textContent).toContain("•");
  });

  it("judges nothing when the caller passes no states, which is what a Free viewer gets", () => {
    // The Pro gate lives where the states are computed (jobs/page.tsx): a Free response has skills stripped
    // server-side, so it passes null and every row renders neutral rather than crossed.
    show({ isPro: false, withStates: false });
    const found = verdicts();
    expect(found.every((v) => v === "unknown")).toBe(true);
  });

  it("does not judge anything when there is no confirmed resume", () => {
    show({ isPro: true, candidate: null });
    const found = verdicts();
    expect(found.every((v) => v === "unknown")).toBe(true);
  });

  it("renders the given states with no candidate object at all", () => {
    // The shape that keeps private data out of this view: states in, no profile touched.
    render(
      <JobDetailView
        job={job}
        candidate={null}
        user={null}
        isPro
        isSaved={false}
        onSave={() => {}}
        onApply={() => {}}
        onBack={() => {}}
        requirementChecks={[
          { text: "Strong SQL and Python", verdict: "match", matched: ["SQL", "Python"], missing: [] },
          { text: "Tableau experience", verdict: "gap", matched: [], missing: ["Tableau"] },
        ]}
      />
    );
    const found = Array.from(document.querySelectorAll('[data-testid="job-requirement"]')).map((el) => el.getAttribute("data-verdict"));
    expect(found.slice(0, 2)).toEqual(["match", "gap"]);
  });
});
