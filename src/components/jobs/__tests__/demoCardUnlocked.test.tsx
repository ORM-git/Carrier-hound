// @vitest-environment jsdom
/**
 * Guest demo funnel (owner, 14 Dec): a card shown during the demo's five follow-up steps is fully open for a
 * guest with no plan, and after the reader comes back from pricing only the top card is open. The flow lane
 * decides which cards carry the flag; these tests pin what the card does with it, and that a card without it
 * still renders exactly as it does today.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobCardContent from "@/components/jobs/JobCardContent";

// The logo keeps its `locked` prop visible to the test: masked tiles never load an image, open ones do.
vi.mock("@/components/CompanyLogo", () => ({
  default: ({ locked }: { locked?: boolean }) => (
    <span data-testid="company-logo" data-locked={locked ? "yes" : "no"} />
  ),
}));

const job = {
  id: "demo-1",
  title: "Growth Marketing Manager",
  company: "Acme Corp",
  location: "Mumbai, Maharashtra, India",
  remote: false,
  remoteScope: "onsite",
  salary: "₹18L - ₹24L",
  category: "marketing",
  country: "IN",
  type: "Full-time",
  description: "You bring 6+ years of experience.",
  skills: [],
  applyUrl: "https://example.test/apply",
  date: "",
  directSource: true,
} as unknown as LiveJob;

function card(props: Partial<React.ComponentProps<typeof JobCardContent>> = {}) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={false}
      signedIn={false}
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
      {...props}
    />,
  );
}

afterEach(cleanup);

describe("a demo-unlocked card", () => {
  it("shows the real company, an open logo, the real place and the real pay for a guest", () => {
    card({ demoUnlocked: true });
    expect(screen.getAllByText("Acme Corp").length).toBeGreaterThan(0);
    expect(screen.queryByText("Verified Employer")).toBeNull();
    expect(screen.getAllByTestId("company-logo").every((el) => el.getAttribute("data-locked") === "no")).toBe(true);
    expect(screen.getAllByText(/Mumbai/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/₹18-24L/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Location locked")).toBeNull();
    expect(screen.queryByLabelText("Salary locked")).toBeNull();
  });

  it("keeps a server-masked row masked: there is no value to reveal", () => {
    card({ demoUnlocked: true, job: { ...job, comp_masked: true } as LiveJob });
    expect(screen.getAllByLabelText("Location locked").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Salary locked").length).toBeGreaterThan(0);
  });
});

describe("the demo guest's score", () => {
  // Funnel lane, 14 Dec, on the build carrying the new tour order: a guest picked Engineering & Software, ten cards
  // rendered unmasked with live Apply buttons, and not one score block anywhere. The tour's first step - the score he
  // named first - dropped out because the card collapsed the slot for every guest. A demo card is a guest looking at a
  // real score computed from the sample resume, so the demo flag has to open that slot.
  it("draws the score panel on a demo-unlocked guest card", () => {
    const { container } = card({ demoUnlocked: true, matchScore: 92 });
    expect(container.querySelector('[data-tour="tour-score"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="card-score-unavailable"]')).toBeNull();
    expect(container.querySelector('[data-testid="mobile-card-score-unavailable"]')).toBeNull();
  });

  it("still collapses the score slot for an ordinary guest", () => {
    const { container } = card({ matchScore: 92 });
    expect(container.querySelector('[data-tour="tour-score"]')).toBeNull();
    expect(container.querySelector('[data-testid="card-score-unavailable"]')).toBeNull();
  });

  it("draws it on a masked guest demo card, and leaves every identity field masked", () => {
    // Owner, 19 Dec: a guest's three cards are blurred the way a free reader's preview is, and the dummy score stays
    // on them - a score is not an identity field. The row here is what the guest read now sends: comp_masked true, no
    // place, no pay, no logo, and a number from the demo's ladder. Without this prop the panel collapsed and the tour's
    // first step pointed at nothing, which is the defect this pins.
    const { container } = card({
      job: { ...job, comp_masked: true, location: "", salary: "", logoUrl: null, companyLogoUrl: null } as LiveJob,
      matchScore: 86,
      demoScoreVisible: true,
    });
    expect(container.querySelector('[data-tour="tour-score"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="card-score-unavailable"]')).toBeNull();
    expect(container.querySelector('[data-testid="mobile-card-score-unavailable"]')).toBeNull();
    expect(screen.getAllByText(/86/).length).toBeGreaterThan(0);
    // And it opens the score slot only: the employer is still the blurred label, the logo still locked, the place and
    // the pay still placeholders.
    expect(screen.queryByText("Acme Corp")).toBeNull();
    expect(screen.getAllByText("Verified Employer").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("company-logo").every((el) => el.getAttribute("data-locked") === "yes")).toBe(true);
    expect(screen.getAllByLabelText("Location locked").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Salary locked").length).toBeGreaterThan(0);
  });
});

describe("a card without the demo flag", () => {
  it("renders exactly as it does today: verified-employer label, locked logo, locked place and pay", () => {
    card();
    expect(screen.getAllByText("Verified Employer").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("company-logo").every((el) => el.getAttribute("data-locked") === "yes")).toBe(true);
    expect(screen.getAllByLabelText("Location locked").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Salary locked").length).toBeGreaterThan(0);
  });

  it("a Pro card is unaffected by the flag's absence", () => {
    card({ isPro: true, signedIn: true });
    expect(screen.queryByText("Verified Employer")).toBeNull();
    expect(screen.queryByLabelText("Location locked")).toBeNull();
  });
});
