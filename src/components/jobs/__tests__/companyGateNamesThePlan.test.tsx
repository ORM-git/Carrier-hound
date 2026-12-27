// @vitest-environment jsdom
// Live walk, 23 Dec 2026, /jobs?id=63824fe4-6e6a-4f34-99eb-6538600e159b, Company tab, Free reader on a masked posting.
// Three surfaces, three explanations for one plan gate: the header said "Company hidden" (true), the Company tab said
// "Company details are not available for this posting" (blames the posting) and the other-jobs section said "Company
// jobs are unavailable for this employer" (blames the employer). On Pro the same page for Bosch Group renders that
// section with five real jobs, so the Free sentence was not merely vague - it was false about someone else's data.
// The gate is the plan; the copy now says so, in the shape of "Job descriptions are part of Pro." on this page.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));

import JobDetailView from "@/components/jobs/JobDetailView";

// A masked row as the server sends it to a Free reader: no company profile, no company id, no identity.
const masked: LiveJob = {
  id: "job-masked-1", title: "Specialist Sales Engineer Cloud India", company: "Verified Employer",
  location: "India", date: "", postedAt: "", salary: "", category: "sales", remote: false, country: "IN",
  type: "Full-time", directSource: true, applyUrl: "https://example.com/j/1", skills: [], description: "",
  scoreRevision: "2026-12-01.f.3", matchScore: 35,
};
const candidate: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "Sales Engineer", summary: "", skills: [],
  experience: [], education: [], certifications: [],
  confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};
const noop = () => {};
const detail = (job: LiveJob, isPro: boolean, planUnknown = false) => (
  <JobDetailView job={job} candidate={candidate} user={null} isPro={isPro} planUnknown={planUnknown} isSaved={false} onSave={noop} onApply={noop} onBack={noop} />
);
afterEach(cleanup);

const companySection = () => {
  const el = document.getElementById("company-section");
  if (!el) throw new Error("Company section not found");
  return el;
};
const text = () => companySection().textContent || "";

describe("the Company tab names the plan, not the posting or the employer", () => {
  it("Free on a masked posting: both sentences name the plan", () => {
    render(detail(masked, false));
    expect(text()).toContain("Company details are part of Pro.");
    expect(text()).toContain("Other open jobs at this company are part of Pro.");
    // The defect itself: neither surface blames the posting or the employer.
    expect(text()).not.toContain("not available for this posting");
    expect(text()).not.toContain("unavailable for this employer");
  });

  it("a reader whose plan is unknown keeps the old sentence rather than claiming a gate we have not confirmed", () => {
    render(detail(masked, false, true));
    expect(text()).not.toContain("Company details are part of Pro.");
  });

  it("Pro keeps the truthful sentences, so the plan copy is not blanket", () => {
    render(detail(masked, true));
    expect(text()).not.toContain("Company details are part of Pro.");
    expect(text()).not.toContain("Other open jobs at this company are part of Pro.");
  });
});
