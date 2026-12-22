// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import FirstJobsWelcome from "../FirstJobsWelcome";
import JobsProductTour, {
  TOUR_STEPS,
  FILTERS_STEP_LOCKED_DESCRIPTION,
  COMPANY_STEP_MASKED_DESCRIPTION,
  FACTS_STEP_MASKED_DESCRIPTION,
  SCORE_STEP_PREVIEW_DESCRIPTION,
} from "../JobsProductTour";
import {
  shouldShowFirstJobsWelcome,
  consumeFirstRunMarker,
  markTourDismissed,
  isTourDismissed,
  setFirstJobsMarker,
} from "@/lib/onboarding/firstJobsExperience";

describe("FirstJobsWelcome Dialog", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders with capped recommendation count and accessible dialog semantics", () => {
    const handleClose = vi.fn();
    const handleConfirm = vi.fn();

    render(
      <FirstJobsWelcome
        isOpen={true}
        onClose={handleClose}
        onConfirm={handleConfirm}
        recommendedCount={18}
        initialLevels=""
      />
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    // Title mentions count
    expect(
      screen.getByText(/Welcome! We found 18 roles in your current recommendations/i)
    ).toBeInTheDocument();
    // Scope note
    expect(screen.getByText(/Here is your current recommendation set/i)).toBeInTheDocument();
  });

  it("renders fallback message when recommendation count is zero or null", () => {
    const handleClose = vi.fn();
    const handleConfirm = vi.fn();

    render(
      <FirstJobsWelcome
        isOpen={true}
        onClose={handleClose}
        onConfirm={handleConfirm}
        recommendedCount={0}
      />
    );

    expect(screen.getByText("Your job preferences are ready")).toBeInTheDocument();
  });

  it("pre-selects initial levels and supports toggling checkboxes", () => {
    const handleClose = vi.fn();
    const handleConfirm = vi.fn();

    render(
      <FirstJobsWelcome
        isOpen={true}
        onClose={handleClose}
        onConfirm={handleConfirm}
        recommendedCount={12}
        initialLevels="entry,senior"
      />
    );

    // Entry and Senior checkboxes should be checked
    const entryCheckbox = screen.getByLabelText(/Entry Level/i) as HTMLInputElement;
    const seniorCheckbox = screen.getByLabelText(/Senior Level/i) as HTMLInputElement;
    const midCheckbox = screen.getByLabelText(/Mid Level/i) as HTMLInputElement;

    expect(entryCheckbox.checked).toBe(true);
    expect(seniorCheckbox.checked).toBe(true);
    expect(midCheckbox.checked).toBe(false);

    // Toggle mid checkbox on
    fireEvent.click(midCheckbox);
    expect(midCheckbox.checked).toBe(true);

    // Toggle entry checkbox off
    fireEvent.click(entryCheckbox);
    expect(entryCheckbox.checked).toBe(false);

    // Click Confirm button
    const confirmButton = screen.getByRole("button", { name: /Confirm & See Jobs/i });
    fireEvent.click(confirmButton);

    expect(handleConfirm).toHaveBeenCalledTimes(1);
    const confirmedLevels = handleConfirm.mock.calls[0][0];
    expect(confirmedLevels).toContain("senior");
    expect(confirmedLevels).toContain("mid");
    expect(confirmedLevels).not.toContain("entry");
  });

  it("supports Clear all and Select all buttons", () => {
    const handleConfirm = vi.fn();

    render(
      <FirstJobsWelcome
        isOpen={true}
        onClose={vi.fn()}
        onConfirm={handleConfirm}
        initialLevels="mid"
      />
    );

    const clearButton = screen.getByRole("button", { name: /Clear all/i });
    fireEvent.click(clearButton);

    const midCheckbox = screen.getByLabelText(/Mid Level/i) as HTMLInputElement;
    expect(midCheckbox.checked).toBe(false);

    const selectAllButton = screen.getByRole("button", { name: /Select all/i });
    fireEvent.click(selectAllButton);

    const confirmButton = screen.getByRole("button", { name: /Confirm & See Jobs/i });
    fireEvent.click(confirmButton);

    expect(handleConfirm).toHaveBeenCalledWith(
      expect.arrayContaining(["intern", "entry", "mid", "senior", "lead"])
    );
  });

  it("calls onClose on Close button, Skip button, or Escape key", () => {
    const handleClose = vi.fn();

    const { rerender } = render(
      <FirstJobsWelcome
        isOpen={true}
        onClose={handleClose}
        onConfirm={vi.fn()}
      />
    );

    // Click Close (X) button
    const closeBtn = screen.getByRole("button", { name: /Close welcome dialog/i });
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(1);

    // Click Skip for now button
    const skipBtn = screen.getByRole("button", { name: /Skip for now/i });
    fireEvent.click(skipBtn);
    expect(handleClose).toHaveBeenCalledTimes(2);

    // Escape key
    fireEvent.keyDown(window, { key: "Escape" });
    expect(handleClose).toHaveBeenCalledTimes(3);

    // Rerender with isOpen={false} -> does not render dialog
    rerender(
      <FirstJobsWelcome
        isOpen={false}
        onClose={handleClose}
        onConfirm={vi.fn()}
      />
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("JobsProductTour Component", () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  it("a guest's last step ends with OK, and the sign-in line sits above it on that step only", () => {
    // Owner, 19 Dec: the demo is a taste, not the shelf. The last step closes with "OK"; the way on to a full feed is
    // the sign-in sentence, which belongs to the last step and must not show up on the earlier ones.
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      document.body.appendChild(el);
    }
    const handleComplete = vi.fn();
    render(
      <JobsProductTour
        isActive
        onComplete={handleComplete}
        onExit={vi.fn()}
        completeLabel="OK"
        completeNote={<button type="button">Sign in for more jobs and your score.</button>}
      />
    );
    expect(screen.queryByText("Sign in for more jobs and your score.")).toBeNull();
    expect(screen.queryByRole("button", { name: /^OK$/ })).toBeNull();
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    }
    expect(screen.getByText("Sign in for more jobs and your score.")).toBeInTheDocument();
    const done = screen.getByRole("button", { name: /^OK$/ });
    fireEvent.click(done);
    expect(handleComplete).toHaveBeenCalledTimes(1);
  });

  it("keeps Done for every reader who is not a guest on the demo", () => {
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      document.body.appendChild(el);
    }
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    }
    expect(screen.getByRole("button", { name: /^Done$/ })).toBeInTheDocument();
    expect(screen.queryByText("Sign in for more jobs and your score.")).toBeNull();
  });

  it("renders nothing when isActive is false", () => {
    render(
      <JobsProductTour
        isActive={false}
        onComplete={vi.fn()}
        onExit={vi.fn()}
      />
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders the 5 defined steps in order and progresses through Next/Back/Complete", () => {
    // Owner, 14 Dec: "5 step dem". Search and the card's match score joined the three original steps.
    expect(TOUR_STEPS).toHaveLength(5);
    expect(TOUR_STEPS.map((s) => s.id)).toEqual(["score", "filters", "company", "facts", "card"]);

    // Create target elements in DOM
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      document.body.appendChild(el);
    }

    const handleComplete = vi.fn();
    const handleExit = vi.fn();

    render(
      <JobsProductTour
        isActive={true}
        onComplete={handleComplete}
        onExit={handleExit}
      />
    );

    // Step 1: the compatibility score on the first card
    expect(screen.getByText("Your compatibility score")).toBeInTheDocument();
    expect(screen.getByText(/1 of 5/i)).toBeInTheDocument();

    // Click Next -> Step 2: filters
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText("Adjust Your Job Preferences")).toBeInTheDocument();
    expect(screen.getByText(/2 of 5/i)).toBeInTheDocument();

    // Click Back -> Step 1
    fireEvent.click(screen.getByRole("button", { name: /Back/i }));
    expect(screen.getByText("Your compatibility score")).toBeInTheDocument();

    // Advance to the last step
    fireEvent.click(screen.getByRole("button", { name: /Next/i })); // filters
    fireEvent.click(screen.getByRole("button", { name: /Next/i })); // company
    expect(screen.getByText("Company and role")).toBeInTheDocument();
    expect(screen.getByText(/3 of 5/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Next/i })); // facts
    fireEvent.click(screen.getByRole("button", { name: /Next/i })); // card
    expect(screen.getByText("Pro opens the full listing")).toBeInTheDocument();
    expect(screen.getByText(/5 of 5/i)).toBeInTheDocument();

    // Click Done button -> onComplete
    const finishBtn = screen.getByRole("button", { name: /Done/i });
    fireEvent.click(finishBtn);
    expect(handleComplete).toHaveBeenCalledTimes(1);
  });

  it("lets the caller name the last step, and still completes once when it is pressed", () => {
    // The demo funnel now ends at sign-up for a guest (owner, 18 Dec), so the last button names that step. Every other
    // run keeps "Done", which the test above pins.
    for (const tour of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", tour);
      document.body.appendChild(el);
    }
    const handleComplete = vi.fn();
    render(
      <JobsProductTour isActive onComplete={handleComplete} onExit={vi.fn()} completeLabel="Sign up" />
    );
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    // Intermediate steps never borrow the caller's label: only the last step's button does.
    expect(screen.queryByRole("button", { name: /Sign up/i })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Done$/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Sign up/i }));
    expect(handleComplete).toHaveBeenCalledTimes(1);
  });

  it("reports each step as it becomes active: 0..4 with a total of 5", () => {
    for (const tour of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", tour);
      document.body.appendChild(el);
    }
    const onStepChange = vi.fn();
    render(
      <JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} onStepChange={onStepChange} />
    );

    // Fired once on mount for the first step.
    expect(onStepChange).toHaveBeenCalledTimes(1);
    expect(onStepChange).toHaveBeenLastCalledWith(0, 5);

    for (let i = 1; i <= 4; i++) {
      fireEvent.click(screen.getByRole("button", { name: /Next/i }));
      expect(onStepChange).toHaveBeenLastCalledWith(i, 5);
    }
    expect(onStepChange.mock.calls.map((c) => c[0])).toEqual([0, 1, 2, 3, 4]);
    expect(onStepChange.mock.calls.every((c) => c[1] === 5)).toBe(true);
  });

  it("does not re-report the same step when the caller passes a new callback identity", () => {
    const el = document.createElement("button");
    el.setAttribute("data-tour", "tour-score");
    document.body.appendChild(el);
    const first = vi.fn();
    const { rerender } = render(
      <JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} onStepChange={first} />
    );
    expect(first).toHaveBeenCalledTimes(1);
    rerender(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} onStepChange={() => {}} />);
    expect(first).toHaveBeenCalledTimes(1);
  });

  // Row 301, live on build fbcf7fa86fbc (22 Dec): the tour's step 2 called scrollIntoView on the All Filters button
  // 33-38 times in about a second, because updateTargetPosition runs on every scroll event and re-centred the anchor
  // each time. The page decayed 3000 -> 1711 -> 352 -> 45 -> 0 and a Free reader could not scroll the feed at all,
  // so the list never reached its next page. The tour may move the page once per step; the reader's scroll is theirs.
  it("moves the page once for a step and leaves the reader's scroll alone", async () => {
    // Every anchor is present, so the tour starts on its real first step instead of waiting or going unanchored.
    const scrollIntoView = vi.fn();
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      // Off screen, so the step has to move the page.
      el.getBoundingClientRect = () =>
        ({ top: 900, left: 10, bottom: 940, right: 100, width: 90, height: 40, x: 10, y: 900, toJSON: () => ({}) }) as DOMRect;
      el.scrollIntoView = scrollIntoView;
      document.body.appendChild(el);
    }

    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 5; i += 1) {
      fireEvent.scroll(window);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
    }

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("calls onExit when Exit button or close button is clicked", () => {
    const filterEl = document.createElement("button");
    filterEl.setAttribute("data-tour", "tour-filters");
    document.body.appendChild(filterEl);
    const scoreEl = document.createElement("div");
    scoreEl.setAttribute("data-tour", "tour-score");
    document.body.appendChild(scoreEl);

    const handleExit = vi.fn();
    render(
      <JobsProductTour
        isActive={true}
        onComplete={vi.fn()}
        onExit={handleExit}
      />
    );

    const exitBtn = screen.getByRole("button", { name: /Exit tour/i });
    fireEvent.click(exitBtn);
    expect(handleExit).toHaveBeenCalledTimes(1);
  });
});

describe("FirstJobsExperience Persistence & Isolation", () => {
  const TEST_USER = "user_abc_123";
  const OTHER_USER = "user_xyz_999";

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("checks eligibility strictly based on user, tab, mode and marker", () => {
    // Unverified / guest -> false
    expect(
      shouldShowFirstJobsWelcome({
        userId: undefined,
        isVerifiedUser: false,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(false);

    // Non-recommended tab -> false
    expect(
      shouldShowFirstJobsWelcome({
        userId: TEST_USER,
        isVerifiedUser: true,
        isRecommendedTab: false,
        isEditMode: false,
      })
    ).toBe(false);

    // Edit mode -> false
    expect(
      shouldShowFirstJobsWelcome({
        userId: TEST_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: true,
      })
    ).toBe(false);

    // Without first-run marker -> false
    expect(
      shouldShowFirstJobsWelcome({
        userId: TEST_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(false);

    // Set first-run marker -> true
    setFirstJobsMarker(TEST_USER);
    expect(
      shouldShowFirstJobsWelcome({
        userId: TEST_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(true);

    // Different user without marker -> false
    expect(
      shouldShowFirstJobsWelcome({
        userId: OTHER_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(false);
  });

  it("isolates consumption and tour dismissal per account", () => {
    setFirstJobsMarker(TEST_USER);
    setFirstJobsMarker(OTHER_USER);

    // Consume for TEST_USER
    consumeFirstRunMarker(TEST_USER);

    expect(
      shouldShowFirstJobsWelcome({
        userId: TEST_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(false);

    // OTHER_USER still has active marker
    expect(
      shouldShowFirstJobsWelcome({
        userId: OTHER_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(true);

    // Tour dismissal isolation
    expect(isTourDismissed(TEST_USER)).toBe(false);
    expect(isTourDismissed(OTHER_USER)).toBe(false);

    markTourDismissed(TEST_USER);
    expect(isTourDismissed(TEST_USER)).toBe(true);
    expect(isTourDismissed(OTHER_USER)).toBe(false);
  });

  it("gracefully handles storage exceptions without crashing", () => {
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError: Access is denied");
    });

    // Should not throw, should return false safely
    expect(
      shouldShowFirstJobsWelcome({
        userId: TEST_USER,
        isVerifiedUser: true,
        isRecommendedTab: true,
        isEditMode: false,
      })
    ).toBe(false);

    expect(isTourDismissed(TEST_USER)).toBe(false);

    getItemSpy.mockRestore();
  });
});

describe("Jobs welcome/tour: desktop integration contracts", () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  const anchor = (tour: string, hidden = false) => {
    const el = document.createElement("button");
    el.setAttribute("data-tour", tour);
    el.textContent = tour;
    if (hidden) el.style.display = "none";
    document.body.appendChild(el);
    return el;
  };

  it("uses the visible desktop control when a hidden mobile control shares the same anchor", () => {
    anchor("tour-filters", true); // mobile Filters button, hidden at desktop
    anchor("tour-filters"); // desktop All Filters
    anchor("tour-score");
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
    // The score anchor is the only other visible one, so two steps: the score, then the filters step the visible
    // desktop All Filters button supplies (the hidden mobile duplicate must not be used).
    expect(screen.getByText(/1 of 2|1 \/ 2|Step 1 of 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText("Adjust Your Job Preferences")).toBeInTheDocument();
  });

  it("skips absent targets and renumbers", () => {
    anchor("tour-filters");
    anchor("tour-score");
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
    expect(screen.getByText(/1 of 2|1 \/ 2|Step 1 of 2/)).toBeInTheDocument();
  });

  // Live, 14 Dec, buildId fe0b28ea3374: with nothing visible at activation this effect used to call onComplete at
  // once, and completion in the demo is the sign-up hand-off - a guest who clicked a category landed on /signup with
  // no tour, about half the time. Now it waits, then shows the first step with nothing to point at.
  it("does not complete when nothing is visible: it shows the first step unanchored instead", async () => {
    const onComplete = vi.fn();
    render(<JobsProductTour isActive onComplete={onComplete} onExit={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onComplete).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getByText("Your compatibility score")).toBeInTheDocument();
    expect(screen.getByText(/1 of 1/)).toBeInTheDocument();
    expect(onComplete).not.toHaveBeenCalled();

    // Done advances the funnel exactly as a normal last step would.
    fireEvent.click(screen.getByRole("button", { name: /Done/i }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("starts on the real steps when the anchors arrive inside the wait", async () => {
    const onComplete = vi.fn();
    render(<JobsProductTour isActive onComplete={onComplete} onExit={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    anchor("tour-score");
    anchor("tour-filters");

    await waitFor(() => expect(screen.getByText(/1 of 2/)).toBeInTheDocument(), { timeout: 4000 });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("waits for the card anchors when only the filter bar has painted, and counts all of them", async () => {
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
    anchor("tour-filters");
    // Long enough for the old behaviour (take whatever exists at the first look) to have locked on the filters alone.
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    anchor("tour-score");
    anchor("tour-company");
    anchor("tour-card-facts");
    anchor("tour-job-details");

    await waitFor(() => expect(screen.getByText(/1 of 5/)).toBeInTheDocument(), { timeout: 4000 });
  });

  // Live, 21 Dec, buildId 7b2c499bc589 at 21:11 IST: a guest on the demo saw "QUICK TOUR - 1 OF 1", the filters step
  // alone, while the feed was slow enough to carry the degraded notice. The activation wait is bounded, so when the
  // cards paint after it the tour keeps only the anchors that existed at the deadline and the other four steps are gone
  // for that reader. A 1 OF 1 tour teaches nothing, and it happens exactly when the feed is slow.
  it("keeps all five steps when the cards paint after the wait, rather than truncating to the filter bar", async () => {
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
    anchor("tour-filters");
    // Past the activation wait: the old behaviour locked the tour to the filters step here.
    await new Promise((r) => setTimeout(r, 2700));
    anchor("tour-score");
    anchor("tour-company");
    anchor("tour-card-facts");
    anchor("tour-job-details");
    // The tour grows to the whole tour and the reader stays on the step they were reading: the filters step is the
    // second of the five, so the card reads 2 of 5 rather than 1 of 1.
    await waitFor(() => expect(screen.getByText(/2 of 5/)).toBeInTheDocument(), { timeout: 3000 });
    expect(screen.getByText("Adjust Your Job Preferences")).toBeInTheDocument();
  }, 12000);

  it("keyboard-only Escape exits the tour", () => {
    anchor("tour-filters");
    const onExit = vi.fn();
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={onExit} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onExit).toHaveBeenCalled();
  });

  it("tour copy makes no score, AI or promotional claims", () => {
    const text = TOUR_STEPS.map((s) => `${s.title} ${s.description}`).join(" ");
    expect(text).not.toMatch(/\bAI\b|match score|%|resume|perks|company profile/i);
  });

  it("welcome makes the page background inert while open and restores it on close", () => {
    const page = document.createElement("div");
    page.id = "page";
    document.body.appendChild(page);
    const { rerender } = render(<FirstJobsWelcome isOpen onClose={vi.fn()} onConfirm={vi.fn()} recommendedCount={12} />);
    expect(page.hasAttribute("inert")).toBe(true);
    expect(screen.getByRole("dialog").closest("[inert]")).toBeNull();
    rerender(<FirstJobsWelcome isOpen={false} onClose={vi.fn()} onConfirm={vi.fn()} recommendedCount={12} />);
    expect(page.hasAttribute("inert")).toBe(false);
  });

  it("independent checkboxes produce an OR selection; unknown count shows the honest fallback", () => {
    const onConfirm = vi.fn();
    render(<FirstJobsWelcome isOpen onClose={vi.fn()} onConfirm={onConfirm} recommendedCount={null} />);
    expect(screen.getByText("Your job preferences are ready")).toBeInTheDocument();
    expect(screen.queryByText(/We found 0/)).toBeNull();
    fireEvent.click(screen.getByLabelText(/Entry Level/));
    fireEvent.click(screen.getByLabelText(/Senior Level/));
    fireEvent.click(screen.getByText("Confirm & See Jobs"));
    expect(onConfirm).toHaveBeenCalledWith(["entry", "senior"]);
  });
});

// Owner, 14 Dec: every filter except category is locked for a free reader and a tap opens the paywall. The filters
// step must therefore invite that tap instead of promising filters the reader cannot use.
describe("the filters step, when filters are locked", () => {
  afterEach(cleanup);

  function mountTour(filtersLocked?: boolean) {
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      document.body.appendChild(el);
    }
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} filtersLocked={filtersLocked} />);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
  }

  it("asks the reader to tap, and does not promise filters the paywall owns", () => {
    mountTour(true);
    expect(screen.getByText("Adjust Your Job Preferences")).toBeInTheDocument();
    expect(screen.getByText(FILTERS_STEP_LOCKED_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByText(/Narrow the list anytime/)).not.toBeInTheDocument();
  });

  it("a reader who is not locked keeps the original line", () => {
    mountTour(false);
    expect(screen.getByText(/Narrow the list anytime by location, job type, work model and experience level\./)).toBeInTheDocument();
    expect(screen.queryByText(FILTERS_STEP_LOCKED_DESCRIPTION)).not.toBeInTheDocument();
  });
});

// Live, 20 Dec 2026: a guest's demo screen showed 3 open cards and 30 masked ones reading "Verified Employer" with
// dots, while steps 3 and 4 promised that every card names the company and carries location, work model, level,
// experience and salary. The tour is the part that was wrong, because a guest's cards are masked by design.
describe("steps 3 and 4, when the feed masks cards", () => {
  afterEach(cleanup);

  function mountTour(cardsMasked?: boolean) {
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      document.body.appendChild(el);
    }
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} cardsMasked={cardsMasked} />);
  }

  it("does not promise that every card names the company", () => {
    mountTour(true);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText("Company and role")).toBeInTheDocument();
    expect(screen.getByText(COMPANY_STEP_MASKED_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByText(/Each card names the company and the role up front/)).not.toBeInTheDocument();
  });

  it("says which cards carry location, work model, level, experience and salary", () => {
    mountTour(true);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText("Job details on the card")).toBeInTheDocument();
    expect(screen.getByText(FACTS_STEP_MASKED_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByText(/sit on the card itself, so the first pass needs no click/)).not.toBeInTheDocument();
  });

  it("an unmasked reader keeps the original lines", () => {
    mountTour(false);
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByText(/Each card names the company and the role up front/)).toBeInTheDocument();
    expect(screen.queryByText(COMPANY_STEP_MASKED_DESCRIPTION)).not.toBeInTheDocument();
  });
});

// Live, 21 Dec 2026: step 1 said the score lets "you see how close a role is to your profile before you open it" to a
// reader with no profile. The demo's open cards all read "PREVIEW SCORE", and a reader with no scorable resume has no
// score at all - the same defect as steps 3 and 4, in the step that points at the number.
describe("step 1, when the score is an example or absent", () => {
  afterEach(cleanup);

  function mountTour(scoreIsPreview?: boolean) {
    for (const anchor of ["tour-score", "tour-filters", "tour-company", "tour-card-facts", "tour-job-details"]) {
      const el = document.createElement("button");
      el.setAttribute("data-tour", anchor);
      document.body.appendChild(el);
    }
    render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} scoreIsPreview={scoreIsPreview} />);
  }

  it("does not promise a score against a profile the reader has not given yet", () => {
    mountTour(true);
    expect(screen.getByText("Your compatibility score")).toBeInTheDocument();
    expect(screen.getByText(SCORE_STEP_PREVIEW_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByText(/how close a role is to your profile before you open it/)).not.toBeInTheDocument();
  });

  it("a reader whose score is really theirs keeps the original line", () => {
    mountTour(false);
    expect(screen.getByText(/so you can see how close a role is to your profile before you open it/)).toBeInTheDocument();
    expect(screen.queryByText(SCORE_STEP_PREVIEW_DESCRIPTION)).not.toBeInTheDocument();
  });
});

// Live, 14 Dec, reproduced twice: with the demo feed still painting, every step's anchor was missing at activation,
// the tour skipped each one and completed itself - and in the demo completion is the sign-up hand-off, so a guest
// went from "pick a category" to /signup having seen nothing.
describe("a tour that has not shown a step yet", () => {
  afterEach(cleanup);

  it("waits for the page to paint instead of completing itself", async () => {
    const onComplete = vi.fn();
    render(<JobsProductTour isActive onComplete={onComplete} onExit={vi.fn()} />);
    // No anchors in the DOM at all, which is the state the demo's feed leaves behind for a moment.
    await act(async () => {});
    expect(onComplete).not.toHaveBeenCalled();

    // The card arrives: the tour shows its first step and still does not complete.
    const anchor = document.createElement("button");
    anchor.setAttribute("data-tour", "tour-score");
    document.body.appendChild(anchor);
    window.dispatchEvent(new Event("resize"));
    await act(async () => {});
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByText("Your compatibility score")).toBeInTheDocument();
  });
});

// A guest's last step closes with "OK", and the way on is the sign-in line above it (owner, 19 Dec). The component
// takes both as props, so a prop-level test cannot see whether /jobs actually passes them - and that wiring is the
// change. Read the page's own call site instead: it is the assertion that fails when the label or the line is dropped
// or handed to a reader who is not a guest.
describe("/jobs hands the tour its guest-only ending", () => {
  const page = readFileSync(join(process.cwd(), "src/app/jobs/page.tsx"), "utf8");

  it("labels the last step OK for a guest on the demo, and leaves every other reader on the default", () => {
    expect(page).toMatch(/completeLabel=\{demo && !user \? "OK" : undefined\}/);
  });

  // The destination of that line is not asserted here any more. This cell used to grep the page's source for the
  // onClick expression, which cannot tell a control that carries the funnel's entry from one that carries /jobs - and
  // it went on passing while the line under the guest's cards still landed on /jobs (row 157). The destination is
  // pinned and both controls are driven in src/app/jobs/__tests__/guestDemoFunnel.test.tsx, where the tour and the
  // line are rendered together and a click is what is measured.
});

