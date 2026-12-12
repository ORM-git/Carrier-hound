// @vitest-environment jsdom
// One paywall component for Radar, Tracker and the Jobs tap (owner, 10 Dec: "same look and same
// behaviour as the tracker paywall"). This pins the jobs variant's copy, the plan chips, the CTA and
// the in-card back control, so the jobs screen cannot drift back to a second hand-rolled paywall.
import React from "react";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PLAN_PRICING } from "@/config/plans";
import ProLockScreen from "../ProLockScreen";

(globalThis as { React?: typeof React }).React = React; // automatic JSX runtime; vitest here uses the classic one

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

it("renders the jobs variant with the job-detail copy and the shared plan chips", () => {
  render(<ProLockScreen kind="jobs" />);
  expect(screen.getByTestId("pro-lock-screen").getAttribute("data-kind")).toBe("jobs");
  expect(screen.getByRole("heading", { name: "Unlock full job details" })).toBeTruthy();
  expect(
    screen.getByText("Upgrade to Career Monke Pro to see verified employer names, salaries, remote scope and direct apply links.")
  ).toBeTruthy();
  // Prices and durations come from PLAN_PRICING, never hardcoded here.
  for (const id of ["weekly", "monthly", "quarterly"] as const) {
    expect(screen.getByText(`₹${PLAN_PRICING[id].price_inr.toLocaleString("en-IN")}`)).toBeTruthy();
    expect(screen.getByText(`${PLAN_PRICING[id].duration_days} days`)).toBeTruthy();
  }
  const cta = screen.getByRole("link", { name: "View Pro plans" });
  expect(cta.getAttribute("href")).toBe("/pricing");
});

it("uses the in-card back control for the list it opened from, and a link to /jobs without one", () => {
  const onBack = vi.fn();
  const first = render(<ProLockScreen kind="jobs" onBack={onBack} />);
  fireEvent.click(screen.getByRole("button", { name: "Back to all jobs" }));
  expect(onBack).toHaveBeenCalledTimes(1);
  first.unmount();

  render(<ProLockScreen kind="jobs" />);
  expect(screen.getByRole("link", { name: "Back to all jobs" }).getAttribute("href")).toBe("/jobs");
});

it("keeps the tracker and radar variants on their own copy", () => {
  const tracker = render(<ProLockScreen kind="tracker" />);
  expect(screen.getByRole("heading", { name: "Unlock application tracker" })).toBeTruthy();
  tracker.unmount();
  render(<ProLockScreen kind="radar" />);
  expect(screen.getByRole("heading", { name: "Unlock the 3D job radar" })).toBeTruthy();
});
