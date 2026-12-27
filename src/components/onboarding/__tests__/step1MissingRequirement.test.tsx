// @vitest-environment jsdom
/**
 * Owner walk, 19 Dec: with Job type unselected the reader met a Next button that did nothing and a page that said
 * nothing - no message anywhere in the DOM, no way to learn what was missing. That is a dead end on the step that
 * gates payment and the feed, so the press is now answered: it names the row that is missing and does not advance.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import OnboardingStep1 from "@/components/onboarding/OnboardingStep1";

const base = {
  roles: [] as string[],
  onToggleRole: vi.fn(),
  onRemoveRole: vi.fn(),
  employmentTypes: [] as string[],
  onToggleEmploymentType: vi.fn(),
  country: "India",
  onSelectCountry: vi.fn(),
  openToRemote: false,
  onToggleOpenToRemote: vi.fn(),
  workAuth: "",
  onSelectWorkAuth: vi.fn(),
  onNext: vi.fn(),
  onLogout: vi.fn(),
};

const nextButton = () => screen.getAllByTestId(/btn-onboarding-step1-next/)[0];

afterEach(cleanup);

describe("Step 1 answers a press it cannot honour", () => {
  it("names the missing row instead of doing nothing, and does not advance", () => {
    const onNext = vi.fn();
    render(<OnboardingStep1 {...base} onNext={onNext} />);
    expect(screen.queryByTestId("onboarding-step1-missing")).toBeNull();

    fireEvent.click(nextButton());

    // Both trees render it (mobile and desktop); one is display:none, so every copy must say the same thing.
    const alerts = screen.getAllByTestId("onboarding-step1-missing");
    expect(alerts.length).toBeGreaterThan(0);
    for (const alert of alerts) {
      expect(alert.getAttribute("role")).toBe("alert");
      expect(alert.textContent).toMatch(/job role/i);
      expect(alert.textContent).toMatch(/job type/i);
    }
    expect(onNext).not.toHaveBeenCalled();
  });

  it("names only the row that is actually missing", () => {
    const onNext = vi.fn();
    render(<Step1With roles={["engineering"]} onNext={onNext} />);
    fireEvent.click(nextButton());
    const alert = screen.getAllByTestId("onboarding-step1-missing")[0];
    expect(alert.textContent).toMatch(/job type/i);
    expect(alert.textContent).not.toMatch(/job role/i);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("stops saying what is missing as soon as the reader chooses it, without a second press", () => {
    const onNext = vi.fn();
    const { rerender } = render(<OnboardingStep1 {...base} onNext={onNext} />);
    fireEvent.click(nextButton());
    expect(screen.getAllByTestId("onboarding-step1-missing").length).toBeGreaterThan(0);

    // The reader does what the message asked - picks a role and a job type - and the message must go, not wait for
    // another press to notice.
    // Half done: the message stays, and now names only what is still missing.
    rerender(<OnboardingStep1 {...base} roles={["engineering"]} onNext={onNext} />);
    expect(screen.getAllByTestId("onboarding-step1-missing")[0].textContent).toMatch(/job type/i);
    expect(screen.getAllByTestId("onboarding-step1-missing")[0].textContent).not.toMatch(/job role/i);

    // Done: the message goes on its own, without another press.
    rerender(<OnboardingStep1 {...base} roles={["engineering"]} employmentTypes={["full_time"]} onNext={onNext} />);
    expect(screen.queryByTestId("onboarding-step1-missing")).toBeNull();
    expect(onNext).not.toHaveBeenCalled();
  });

  it("advances once both are chosen, and clears the message", () => {
    const onNext = vi.fn();
    render(<Step1With roles={["engineering"]} employmentTypes={["full_time"]} onNext={onNext} />);
    fireEvent.click(nextButton());
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("onboarding-step1-missing")).toBeNull();
  });
});

function Step1With(props: Partial<typeof base>) {
  return <OnboardingStep1 {...base} {...props} />;
}
