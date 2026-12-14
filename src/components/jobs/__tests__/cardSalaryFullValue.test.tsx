// @vitest-environment jsdom
/**
 * The card prints the compact salary ("₹25-50L") because that is what the cell can hold. The compaction drops the
 * yearly suffix, so the period used to exist nowhere on the card: no visible text, no title, no aria-label.
 *
 * Main, 14 Dec: fix the ambiguity, not the design. The visible label stays exactly as it is; the full value - the
 * numbers and the period - rides on the cell as its title and its aria-label, so hover and assistive tech say what
 * the number means. These render the card and check both surfaces.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobCardContent from "@/components/jobs/JobCardContent";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const base = {
  id: "salary-1",
  title: "Senior Application Security Engineer",
  company: "OpenAI",
  location: "Bengaluru, India",
  remote: false,
  remoteScope: "onsite",
  salary: "",
  category: "engineering",
  country: "IN",
  type: "Full-time",
  description: "",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
} as unknown as LiveJob;

function renderCard(job: LiveJob) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro
      isSaved={false}
      matchScore={null}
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

afterEach(cleanup);

describe("card salary cell carries the full value for hover and assistive tech", () => {
  it("prints the compact range and carries the numbers plus the period", () => {
    const job = { ...base, salary: "₹25,00,000 - ₹50,00,000 /yr" } as LiveJob;
    const { container } = renderCard(job);

    // The visible cell is still the compact spelling: no design change.
    const cell = screen.getAllByText("₹25-50L")[0];
    expect(cell).toBeTruthy();

    // The full value, period included, is on the cell itself.
    const labelled = Array.from(container.querySelectorAll("[aria-label]")).find(
      (el) => el.getAttribute("aria-label") === "₹25,00,000 - ₹50,00,000 /yr",
    ) as HTMLElement | undefined;
    expect(labelled).toBeTruthy();
    expect(labelled!.getAttribute("title")).toBe("₹25,00,000 - ₹50,00,000 /yr");
    // And the element the reader sees is the one carrying it.
    expect(labelled!.textContent?.trim()).toBe("₹25-50L");
  });

  it("keeps a non-yearly period visible in the full value", () => {
    const job = { ...base, salary: "₹80,000 /mo" } as LiveJob;
    const { container } = renderCard(job);

    const labelled = Array.from(container.querySelectorAll("[aria-label]")).find(
      (el) => (el.getAttribute("aria-label") || "").indexOf("/mo") >= 0,
    ) as HTMLElement | undefined;
    expect(labelled).toBeTruthy();
  });

  it("a row with no salary says Unlisted and needs no invented value", () => {
    const { container } = renderCard(base as LiveJob);
    expect(screen.getAllByText("Unlisted").length).toBeGreaterThan(0);
    const invented = Array.from(container.querySelectorAll("[aria-label]")).filter(
      (el) => (el.getAttribute("aria-label") || "").indexOf("₹") >= 0,
    );
    expect(invented).toHaveLength(0);
  });
});
