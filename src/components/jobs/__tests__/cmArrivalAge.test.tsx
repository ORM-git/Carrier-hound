// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import JobCardContent, { cmArrivalAt } from "../JobCardContent";
import { arrivalAgeLabel, arrivalFooterLabel } from "@/lib/jobs/cardAge";
import type { LiveJob } from "@/lib/jobs/service";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const noop = () => {};
const base = {
  id: "j1",
  title: "Analyst",
  company: "Acme",
  location: "Remote",
  date: "",
  salary: "",
  category: "data",
  remote: true,
  country: "US",
  type: "full-time",
  directSource: true,
  applyUrl: "",
} as unknown as LiveJob;
const card = (job: Partial<LiveJob>) =>
  render(
    <JobCardContent
      job={{ ...base, ...job } as LiveJob}
      index={0}
      isPro
      isSaved={false}
      matchScore={null as any}
      isRecent={false}
      postedRelative={arrivalAgeLabel(job.firstSeenAt, NOW) || null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={arrivalFooterLabel}
      handleToggleApplied={noop}
      handleSaveJob={noop as any}
      handleSelectJob={noop as any}
      handleLockedAction={noop as any}
    />
  );
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CM arrival age (first_seen_at), never employer posting time", () => {
  it("valid arrival: normalized ISO", () => {
    expect(cmArrivalAt({ firstSeenAt: "2026-11-26T10:00:00Z" }, NOW)).toBe(
      "2026-11-26T10:00:00.000Z"
    );
  });
  it("missing, empty, non-string, unparseable or future arrival is null", () => {
    for (const v of [
      undefined,
      null,
      "",
      "  ",
      123,
      "not-a-date",
      "2026-13-45T99:00:00Z",
      "2026-11-26T13:00:00Z",
    ]) {
      expect(cmArrivalAt({ firstSeenAt: v as any }, NOW)).toBeNull();
    }
    expect(cmArrivalAt(null, NOW)).toBeNull();
  });
  it("tolerates small clock skew (under 5 min ahead)", () => {
    expect(cmArrivalAt({ firstSeenAt: "2026-11-26T12:03:00Z" }, NOW)).not.toBeNull();
  });
  it("mobile card footer shows the arrival age, not postedAt", () => {
    card({
      firstSeenAt: new Date(NOW - 2 * 3600_000).toISOString(),
      postedAt: "2026-10-01T00:00:00Z",
    });
    const age = screen.getByTestId("cm-arrival-age").textContent || "";
    expect(age).toBe("Added 2 hours ago");
    expect(age).not.toContain("2026-10-01");
  });
  it("keeps the relative age in the footer after the five-day tag expires", () => {
    card({ firstSeenAt: new Date(NOW - 5 * 86_400_000).toISOString() });
    expect(screen.getByTestId("job-card-posted-tag").textContent).toContain("Added 5 days ago");
    expect(screen.getByTestId("cm-arrival-age").textContent).toBe("Added 5 days ago");

    cleanup();
    card({ firstSeenAt: new Date(NOW - 6 * 86_400_000).toISOString() });
    expect(screen.queryByTestId("job-card-posted-tag")).toBeNull();
    expect(screen.getByTestId("cm-arrival-age").textContent).toBe("Added 6 days ago");
    expect(screen.getAllByText("Analyst").length).toBeGreaterThan(0);
  });
  // Owner's rule, 29 Dec 2026: an unknown arrival prints NOTHING. It used to print "Recently", which is a recency
  // claim about a date the card does not have - and the employer's postedAt is not a substitute, because a job the
  // employer published in October may have been first seen by us yesterday. The assertion is absence, not a
  // substitute word: a card that printed any other filler would fail here too.
  it("prints nothing for a missing arrival, even when postedAt exists", () => {
    card({ postedAt: "2026-10-01T00:00:00Z" });
    expect(screen.getByTestId("cm-arrival-age").textContent).toBe("");
  });
  // A future arrival is a bad clock, never "Just now" and never a recency claim: the helper's own rule. Absence again.
  it("prints nothing for an arrival more than five minutes in the future", () => {
    card({ firstSeenAt: new Date(NOW + 5 * 60_000 + 1).toISOString() });
    expect(screen.getByTestId("cm-arrival-age").textContent).toBe("");
  });
  it("prints nothing for an unparseable arrival", () => {
    card({ firstSeenAt: "garbage", postedAt: "2026-10-01T00:00:00Z" });
    expect(screen.getByTestId("cm-arrival-age").textContent).toBe("");
  });
});
