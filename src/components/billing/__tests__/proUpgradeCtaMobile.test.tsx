// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// The screen asks for the session to decide whether Sign Out belongs here.
const session = { value: null as null | { access_token: string } };
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: session.value } }), signOut: async () => {} },
  }),
}));
(globalThis as { React?: typeof React }).React = React; // the component relies on the automatic JSX runtime; vitest here uses the classic one
import ProUpgradeScreen from "../ProUpgradeScreen";
import { PLAN_PRICING } from "@/config/plans";

afterEach(() => {
  cleanup();
  session.value = null;
});

// Owner, 15 Dec: this screen used to be its own design (sticky blue CTA, cramped plan cards, features in boxes) and the
// tracker's lock screen is the one he wants everywhere. These assertions are the shared design's contract, not the old
// layout's: one CTA, in flow, linking to pricing, above the back row, with the plan cards reading PLAN_PRICING.
it("renders the shared paywall design with its own copy", () => {
  render(<ProUpgradeScreen title="Unlock Full Job Details" subtitle="Upgrade for details." />);
  const screenEl = screen.getByTestId("pro-upgrade-screen");
  expect(screenEl.textContent).toContain("Unlock Full Job Details");
  expect(screenEl.textContent).toContain("Upgrade for details.");
  const cta = screenEl.querySelector('a[href="/pricing"]');
  expect(cta?.textContent).toContain("View Pro plans");
  for (const plan of ["weekly", "monthly", "quarterly"] as const) {
    expect(screenEl.textContent).toContain(PLAN_PRICING[plan].name);
    expect(screenEl.textContent).toContain(PLAN_PRICING[plan].price_inr.toLocaleString("en-IN"));
  }
});

// The CTA destination is load-bearing: a locked job card whose CTA went back to the job would let the reader tap
// "unlock", land where they started and never see a price. So it goes to the plans, carrying the job as ?next=,
// which /pricing reads back to return the reader after paying (pricing/page.tsx, safeInternalPath("next")).
it("sends the reader to the plans, and back to the job after paying", () => {
  render(<ProUpgradeScreen nextPath="/jobs?id=abc" />);
  const screenEl = screen.getByTestId("pro-upgrade-screen");
  const cta = screenEl.querySelector('a[href="/pricing?next=%2Fjobs%3Fid%3Dabc"]');
  const back = screenEl.querySelector('a[href="/jobs"]');
  expect(cta?.textContent).toContain("View Pro plans");
  expect(back?.textContent).toContain("Back to jobs");
  expect(cta!.compareDocumentPosition(back!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("shows Sign Out only to a signed-in reader", async () => {
  render(<ProUpgradeScreen />);
  await screen.findByTestId("pro-upgrade-screen");
  expect(screen.queryByTestId("pro-upgrade-sign-out")).toBeNull();
  cleanup();
  session.value = { access_token: "t" };
  render(<ProUpgradeScreen />);
  expect(await screen.findByTestId("pro-upgrade-sign-out")).toBeTruthy();
});
