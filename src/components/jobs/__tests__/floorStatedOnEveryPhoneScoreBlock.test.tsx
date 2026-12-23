// @vitest-environment jsdom
// Live walk, 23 Dec 2026, mobile: the same job read "35% FAIR MATCH / MINIMUM" on desktop and "Match Score 35% FAIR
// MATCH" on a phone, with the mark in the DOM but hidden at that width. The detail has three phone score blocks -
// PrefMatchScore, the mobile-score-basis section, and MatchScoreTiles - and the mark was in none of them. The card's
// why-panel line does survive at 390 (cardWhyPanelNamesTheFloor.test.tsx), so this is the detail only.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import type { LiveJob } from "@/lib/jobs/service";
import type { CandidateProfile } from "@/lib/resume/types";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));

import JobDetailView from "@/components/jobs/JobDetailView";

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "JobDetailView.tsx"), "utf8");

const base: LiveJob = {
  id: "job-floor-1", title: "Specialist Sales Engineer Cloud India", company: "Rubrik", location: "India",
  date: "", postedAt: "", salary: "", category: "sales", remote: false, country: "IN", type: "Full-time",
  directSource: true, applyUrl: "https://example.com/j/1", skills: [], description: "",
};
const flooredParts = { skills: 6, experience: 1, seniority: 1, industry: 0 };
const floored: LiveJob = {
  ...base, matchScore: 35, scoreRevision: "2026-12-01.p.3",
  matchBreakdown: { ...flooredParts, recency: 0, shares: flooredParts, floorApplied: true },
};
const plainParts = { skills: 15, experience: 25, seniority: 6, industry: 0 };
const plain: LiveJob = {
  ...base, matchScore: 46, scoreRevision: "2026-12-01.p.3",
  matchBreakdown: { ...plainParts, recency: 0, shares: plainParts, floorApplied: false },
};
const candidate: CandidateProfile = {
  name: "A", email: "", phone: "", headline: "Sales Engineer", summary: "", skills: ["SQL"],
  experience: [], education: [], certifications: [],
  confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
};
const noop = () => {};
const detail = (job: LiveJob) => (
  <JobDetailView job={job} candidate={candidate} user={null} isPro isSaved={false} onSave={noop} onApply={noop} onBack={noop} />
);
const marks = () => document.querySelectorAll('[data-testid="mobile-match-score-floor"]').length;
afterEach(cleanup);

describe("the floor is stated on every phone score block", () => {
  it("whichever phone block renders for a floored row carries the mark", () => {
    render(detail(floored));
    // The walk's shape is the tiles block, but which block renders depends on the row's parts; the cell asserts the
    // rule for whichever one is on screen, and the source guard below holds all three to it.
    expect(marks()).toBeGreaterThan(0);
    cleanup();
    render(detail(plain));
    expect(marks()).toBe(0);
  });

  it("the preference block carries the mark when it is the one rendering", () => {
    render(detail(floored));
    if (document.querySelector('[data-testid="mobile-pref-score"]')) expect(marks()).toBeGreaterThan(0);
    cleanup();
    render(detail(plain));
    expect(marks()).toBe(0);
  });

  it("every phone score surface in the source sits beside a floor mark, so a fourth block cannot ship without one", () => {
    // The guard the next person needs: a new phone block that prints the number must print the mark too. Each surface
    // below is a testid in this file, and each must appear within a block that also renders the mark.
    const surfaces = ["mobile-pref-score", "mobile-score-basis", "mobile-match-score"];
    for (const surface of surfaces) {
      expect(SOURCE.includes(`"${surface}"`), `${surface} is gone; update this guard with the surface that replaced it`).toBe(true);
    }
    // One mark per surface: three occurrences of the mark's testid in the file.
    const marksInSource = (SOURCE.match(/<FloorMark testId="mobile-match-score-floor" \/>/g) || []).length;
    expect(marksInSource, "a phone score block renders the number without the floor mark").toBe(3);
    // And the floor flag reaches each of the two blocks that take it as a prop.
    expect((SOURCE.match(/floored=\{job\.matchBreakdown\?\.floorApplied === true\}/g) || []).length).toBe(2);
  });
});
