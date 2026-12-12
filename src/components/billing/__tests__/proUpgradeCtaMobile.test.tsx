// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// The screen asks for the session to decide whether Sign Out belongs here, so the double answers it:
// a guest, which is the case this screen is reached from.
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }), signOut: async () => {} },
  }),
}));
(globalThis as { React?: typeof React }).React = React; // the component relies on the automatic JSX runtime; vitest here uses the classic one
import ProUpgradeScreen from "../ProUpgradeScreen";

afterEach(cleanup);

it("pins the plan CTA to the bottom of the viewport on mobile and leaves desktop static", () => {
  render(<ProUpgradeScreen title="Unlock Full Job Details" />);
  const cta = screen.getByTestId("pro-upgrade-cta");
  const classes = cta.className.split(/\s+/);
  expect(classes).toContain("sticky");
  expect(classes).toContain("bottom-0");
  expect(classes).toContain("sm:static");
  expect(cta.querySelector('a[href="/pricing"]')?.textContent).toContain("View Pro Plans");
});

it("keeps the CTA link and the secondary navigation, with the CTA before the secondary row", () => {
  render(<ProUpgradeScreen />);
  const cta = screen.getByTestId("pro-upgrade-cta");
  const back = screen.getByText("← Back to Home");
  expect(cta.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
