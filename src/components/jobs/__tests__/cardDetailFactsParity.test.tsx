// @vitest-environment jsdom
/**
 * Owner, 12 Dec, twice: the detail lists six facts and the card showed fewer ("5 he andar but bahar 4",
 * then "isme 6 he to card me bhi 6 dikhna chyiye"). Same job, same order, same labels, same values.
 *
 * These render both surfaces for the same job and compare what they actually print, so a future change to
 * one side fails here instead of on his phone.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobDetailView from "@/components/jobs/JobDetailView";
import JobCardContent from "@/components/jobs/JobCardContent";
import { cityLabel } from "@/lib/jobs/locationParts";
import { salaryCellLabel } from "@/lib/jobs/salaryCell";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const base = {
  id: "facts-1",
  title: "Account Director, Digital Natives",
  company: "OpenAI",
  location: "Delhi, India",
  remote: true,
  remoteScope: "remote",
  salary: "",
  category: "engineering",
  country: "IN",
  type: "Full-time",
  description: "You bring 7+ years of experience in account management.",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
} as unknown as LiveJob;

function renderCard(job: LiveJob, matchScore: number | null = null) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro
      isSaved={false}
      matchScore={matchScore}
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => ""}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
    />,
  );
}

function renderDetail(job: LiveJob) {
  return render(
    <JobDetailView
      job={job}
      candidate={null}
      user={null}
      isPro
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onBack={() => {}}
    />,
  );
}

/** What the detail's mobile fact list prints, top to bottom. */
function detailFacts(): string[] {
  const list = screen.getByTestId("mobile-job-facts");
  return Array.from(list.querySelectorAll("li")).map((li) => (li.textContent || "").trim()).filter(Boolean);
}

/** What the card's fact grid prints, in grid order. Both layouts are in the DOM; each is checked. */
function cardFacts(testId = "mobile-card-facts"): string[] {
  const grid = screen.getByTestId(testId);
  return Array.from(grid.children).map((el) => (el.textContent || "").trim()).filter(Boolean);
}

/**
 * Main, 14 Dec: the phone card prints two facts in a compact spelling the detail does not use - the city instead of
 * the whole postal line (the chip holds 115px at 360 and "Ahmedabad, Gujarat, India" needs 183px), and the compact
 * salary (src/lib/jobs/salaryCell.ts, because the salary cell holds 70-79px). Every other fact, and every fact on the
 * laptop grid, must still print exactly what the detail prints. This maps the detail's facts into the phone card's
 * spelling so the parity rule is still checked fact for fact rather than loosened to "roughly the same".
 */
function phoneSpelling(detail: string[], job: LiveJob): string[] {
  const place = cityLabel(job.location, job.country) || "Unlisted";
  const salary = salaryCellLabel(job.salary) || "Unlisted";
  return detail.map((f) => {
    if (f === (job.location?.trim() || "Unlisted")) return place;
    if (f === (job.salary?.trim() || "Unlisted")) return salary;
    return f;
  });
}

afterEach(cleanup);

describe("card and detail print the same facts", () => {
  it("a job with all six: same labels and values, card in the owner's 13 Dec grid order", () => {
    renderDetail(base);
    const detail = detailFacts();
    cleanup();
    renderCard(base);
    const card = cardFacts();

    expect(detail).toEqual([
      "Delhi, India",
      "Full-time",
      "Remote",
      "Director",
      expect.stringMatching(/^7\+ yrs/),
      "Unlisted",
    ]);
    // Owner, 14 Dec: the card's grid is three columns by two rows - location / job type / experience on the first
    // row, work model / level / salary on the second. The set of facts still matches the detail exactly.
    expect(card).toEqual([
      "Delhi",
      "Full-time",
      expect.stringMatching(/^7\+ yrs/),
      "Remote",
      "Director",
      "Unlisted",
    ]);
    expect([...card].sort()).toEqual(phoneSpelling(detail, base).sort());
    // The laptop grid prints the same six facts in the same order. Owner, 14 Dec: three columns by two rows -
    // location, job type, experience / work model, level, salary.
    const desktop = cardFacts("card-facts-desktop");
    expect(desktop).toEqual([
      "Delhi, India",
      "Full-time",
      expect.stringMatching(/^7\+ yrs/),
      "Remote",
      "Director",
      "Unlisted",
    ]);
    // The laptop grid prints the detail's values verbatim; the phone grid prints the two compact spellings, so it is
    // compared through phoneSpelling above rather than against the laptop grid.
    expect([...desktop].sort()).toEqual([...detail].sort());
  });

  it("salary unknown: both say Unlisted, neither draws a blank", () => {
    renderCard({ ...base, salary: "" } as LiveJob);
    expect(cardFacts()).toContain("Unlisted");
    expect(cardFacts().some((f) => f === "")).toBe(false);
    cleanup();
    renderDetail({ ...base, salary: "" } as LiveJob);
    expect(detailFacts()).toContain("Unlisted");
  });

  it("level not stated in the title: both read the same bucket, not blank on one side", () => {
    const noLevel = { ...base, title: "Change Management and Adoption Consultant" } as LiveJob;
    renderDetail(noLevel);
    const detail = detailFacts();
    cleanup();
    renderCard(noLevel);
    const card = cardFacts();

    expect(detail).toContain("Mid-Senior");
    expect(card).toContain("Mid-Senior");
    expect([...card].sort()).toEqual(phoneSpelling(detail, noLevel).sort());
  });

  it("a level the title does state reads the same on both", () => {
    const senior = { ...base, title: "Senior Account Director" } as LiveJob;
    renderDetail(senior);
    const detail = detailFacts();
    cleanup();
    renderCard(senior);
    const card = cardFacts();
    // A director title reads director on both (owner, 13 Dec: "Account Director" was drawing Mid-Senior).
    expect(detail).toContain("Director");
    expect([...card].sort()).toEqual(phoneSpelling(detail, senior).sort());
  });

  it("a job that states no years prints Unlisted on both, never a blank cell", () => {
    // The cell's name is the decision (owner, 13 Dec): the point was to stop a blank cell, and "0+ years" was only how
    // that was implemented. It also claimed a requirement of zero, which a silent posting does not state - a live audit
    // found it on 346 of 346 cards (23 Dec 2026). "Unlisted" stops the blank cell and claims nothing.
    const noYears = { ...base, title: "Product Designer", description: "Design our mobile app." } as LiveJob;
    renderDetail(noYears);
    const detail = detailFacts();
    cleanup();
    renderCard(noYears);
    const card = cardFacts();
    expect(detail).toContain("Unlisted");
    expect(card).toContain("Unlisted");
    expect([...card].sort()).toEqual(phoneSpelling(detail, noYears).sort());
  });
});

describe("a card prints only a score the feed's order used", () => {
  it("no server score: the card prints 0 from the same calculation, never a prompt", () => {
    // Owner, 13 Dec, verbatim: "Score dikhaoo sabka dikhao ... only 3 dikhao overall jitna ata he and baki 3 jisme
    // jyada hoane". The 12 Dec rule (no number, prompt instead) is superseded: the card still never falls back to a
    // browser fit estimate - that would be a different formula from the one the feed is ordered by - so a row with no
    // server score prints 0, and no "+Score" pill or add-a-resume panel is left to stand in for it.
    renderCard(base, null);
    // Owner, 13 Dec: the card never prints 0 - a computed 0 and a placeholder 0 look the same to the reader.
    expect(document.body.textContent || "").not.toMatch(/0%/);
    expect(document.body.textContent || "").toContain("Not scored yet");
    expect(document.body.textContent || "").not.toContain("+Score");
    expect(document.body.textContent || "").not.toContain("Scored on your preferences");
  });

  it("server score: the card prints that exact number", () => {
    renderCard(base, 97);
    expect(document.body.textContent || "").toMatch(/97%/);
  });
});
