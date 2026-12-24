// @vitest-environment jsdom
/**
 * The card's label is the taxonomy section, and nothing at all when the row has none.
 *
 * Live, 24 Dec 2026: a Healthcare feed showed "Senior European Regulatory Affairs Manager" with a pill reading
 * "QA Testing". The pill was built from `job.category` - the legacy 23-value column - and the mobile line read
 * `jobFunctionCategory || category`, which fell through to the same legacy value because nothing ever set
 * `jobFunctionCategory` on a row.
 *
 * Both surfaces are rendered here. The cell that matters is the second one: a row that carries a legacy `category` and
 * NO section must print no label. A missing label is honest; a wrong one is what he photographed.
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
  id: "label-1",
  title: "Senior European Regulatory Affairs Manager",
  company: "Vizen Lifesciences",
  location: "Hyderabad, India",
  remote: false,
  remoteScope: "onsite",
  salary: "",
  category: "qa-testing",
  country: "IN",
  type: "Full-time",
  description: "",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
} as unknown as LiveJob;

function renderCard(job: LiveJob, pills: string[]) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro
      isSaved={false}
      matchScore={null}
      isRecent={false}
      postedRelative={null}
      companyPills={pills}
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

describe('the card label is the taxonomy section', () => {
  it('prints the section when the row has one, and never the legacy category', () => {
    const job = { ...base, jobFunctionSection: "Clinical & Regulatory" } as LiveJob;
    renderCard(job, ["Clinical & Regulatory"]);
    expect(screen.getAllByText("Clinical & Regulatory").length).toBeGreaterThan(0);
    expect(screen.queryByText(/qa-testing/i)).toBeNull();
    expect(screen.queryByText(/qa testing/i)).toBeNull();
  });

  it('falls back to the TAXONOMY category, never the legacy one', () => {
    // The row carries a legacy `category` ("qa-testing") AND a taxonomy category ("Healthcare"). The label must be the
    // taxonomy one: the two columns are different vocabularies and picking the wrong one is the whole original bug.
    const job = { ...base, jobFunctionSection: null, jobFunctionCategory: "Healthcare" } as LiveJob;
    renderCard(job, ["Healthcare"]);
    expect(screen.getAllByText("Healthcare").length).toBeGreaterThan(0);
    expect(screen.queryByText(/qa-testing/i)).toBeNull();
  });

  it('prints no label at all when the row has neither taxonomy field, even though it has a legacy category', () => {
    const job = { ...base, jobFunctionSection: null } as LiveJob;
    const { container } = renderCard(job, []);
    // The legacy value must not appear anywhere on the card.
    expect(container.textContent).not.toMatch(/qa-testing/i);
    expect(container.textContent).not.toMatch(/qa testing/i);
    // And no pill container was drawn.
    expect(screen.queryByTestId("job-card-category-pills")).toBeNull();
  });
});
