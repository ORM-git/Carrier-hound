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
      cardZeroSkills={false}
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

afterEach(cleanup);

describe("card and detail print the same facts", () => {
  it("a job with all six: same order, same labels, same values", () => {
    renderDetail(base);
    const detail = detailFacts();
    cleanup();
    renderCard(base);
    const card = cardFacts();

    expect(detail).toEqual([
      "Delhi, India",
      "Full-time",
      "Remote",
      "Mid-Senior Level",
      expect.stringMatching(/^7\+ years/),
      "Not disclosed",
    ]);
    expect(card).toEqual(detail);
    // The desktop grid prints the same six, in the same order.
    expect(cardFacts("card-facts-desktop")).toEqual(detail);
  });

  it("salary unknown: both say Not disclosed, neither draws a blank", () => {
    renderCard({ ...base, salary: "" } as LiveJob);
    expect(cardFacts()).toContain("Not disclosed");
    expect(cardFacts().some((f) => f === "")).toBe(false);
    cleanup();
    renderDetail({ ...base, salary: "" } as LiveJob);
    expect(detailFacts()).toContain("Not disclosed");
  });

  it("level not stated in the title: both read the same bucket, not blank on one side", () => {
    const noLevel = { ...base, title: "Change Management and Adoption Consultant" } as LiveJob;
    renderDetail(noLevel);
    const detail = detailFacts();
    cleanup();
    renderCard(noLevel);
    const card = cardFacts();

    expect(detail).toContain("Mid-Senior Level");
    expect(card).toContain("Mid-Senior Level");
    expect(card).toEqual(detail);
  });

  it("a level the title does state reads the same on both", () => {
    const senior = { ...base, title: "Senior Account Director" } as LiveJob;
    renderDetail(senior);
    const detail = detailFacts();
    cleanup();
    renderCard(senior);
    const card = cardFacts();
    expect(detail).toContain("Senior Level");
    expect(card).toEqual(detail);
  });
});

describe("a card prints only a score the feed's order used", () => {
  it("no server score: no percentage anywhere on the card", () => {
    // Owner decision 12 Dec. The card used to fall back to a browser fit estimate, a different formula from the one the
    // feed is ordered by, so the number could contradict the order. It now prints none, and the CTA panel prompts instead.
    renderCard(base, null);
    expect(document.body.textContent || "").not.toMatch(/\d+%/);
    expect(screen.getAllByText(/Match Score/).length).toBeGreaterThan(0);
  });

  it("server score: the card prints that exact number", () => {
    renderCard(base, 97);
    expect(document.body.textContent || "").toMatch(/97%/);
  });
});

describe("six facts, always six", () => {
  it("a job that states nothing still prints six facts on both surfaces, as placeholders", () => {
    const sparse = {
      id: "sparse-1",
      title: "Associate",
      company: "Acme",
      location: "Remote",
      remote: true,
      remoteScope: "remote",
      salary: "",
      category: "",
      country: "IN",
      type: "",
      description: "",
      skills: [],
      applyUrl: "",
      date: "",
      directSource: true,
    } as unknown as LiveJob;
    renderCard(sparse);
    const card = cardFacts();
    expect(card).toHaveLength(6);
    expect(card).toEqual(["Location unlisted", "Not specified", "Remote", "Entry Level", "Not specified", "Not disclosed"]);
    expect(cardFacts("card-facts-desktop")).toEqual(card);
    // No zero and no blank slot where a fact is unknown.
    expect((document.body.textContent || "")).not.toMatch(/0\+\s*years/);
    cleanup();
    renderDetail(sparse);
    expect(detailFacts()).toEqual(card);
  });
});
