// @vitest-environment jsdom
/**
 * Keeper review, 12 Dec: the card marker read job.tierProvenance, but the whitelist mapper that builds each row
 * never copied the field, so on the page that produced the owner's screenshot the ladder marker and the notice were
 * always null. This is the test that would have caught it: a row that carries provenance, through the real service
 * mapper, to a rendered card showing the pill.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a>,
}));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div data-testid="company-logo" /> }));

let rows: any[] = [];
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const b: any = {};
    for (const m of ["select", "eq", "in", "is", "not", "ilike", "or", "order", "range", "limit"]) {
      b[m] = () => b;
    }
    b.then = (res: any, rej: any) => Promise.resolve({ data: rows, error: null, count: null }).then(res, rej);
    return { from: () => b, auth: { getSession: async () => ({ data: { session: null } }) } };
  },
}));

const row = {
  id: "prov-1", title: "Frontend Developer", company: "Fixture", location: "Remote", remote: true,
  remote_scope: "worldwide", remote_eligibility: "worldwide", job_type: "full-time",
  country: "India", country_code: "IN", category: "engineering",
  posted_at: "2026-12-10T00:00:00Z", created_at: "2026-12-10T00:00:00Z", first_seen_at: "2026-12-10T00:00:00Z",
  is_active: true, status: "active", source_type: null,
  tierProvenance: { tier: 4, relaxations: ["category"] },
};

const profile = { roles: ["frontend developer"], experienceLevel: "mid", employmentTypes: ["full-time"], categories: ["engineering"], countryCode: "IN", country: "India" } as any;

afterEach(cleanup);

describe("provenance survives the row mapper and reaches the card", () => {
  it("keeps tierProvenance on the mapped LiveJob", async () => {
    rows = [row];
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ sortBy: "newest", pageSize: 25, preferences: profile } as any);
    expect(res.jobs.length).toBeGreaterThan(0);
    expect(res.jobs[0].tierProvenance).toEqual({ tier: 4, relaxations: ["category"] });
  });

  it("renders the widened pill on that card", async () => {
    rows = [row];
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const JobCardContent = (await import("@/components/jobs/JobCardContent")).default;
    const res = await getLiveJobs({ sortBy: "newest", pageSize: 25, preferences: profile } as any);
    const job = res.jobs[0];

    render(
      <JobCardContent
        job={job}
        index={0}
        isPro
        salaryVisible
        locationVisible
        isSaved={false}
        matchScore={80}
        cardZeroSkills={false}
        isRecent
        postedRelative="1d ago"
        companyPills={[]}
        locInfo={{ primary: job.location || "Remote", extraCount: 0, all: [job.location || "Remote"] }}
        jobLevel="Mid"
        formattedJobType="Full-time"
        getTagColorClass={() => ""}
        formatRelativeTime={() => "1d ago"}
        handleHideJob={() => {}}
        handleToggleApplied={() => {}}
        handleSaveJob={() => {}}
        handleSelectJob={() => {}}
        handleLockedAction={() => {}}
      />
    );

    const markers = screen.getAllByTestId("job-card-widened");
    expect(markers.length).toBeGreaterThan(0);
    expect(markers[0].textContent).toContain("Related · category");
  });
});
