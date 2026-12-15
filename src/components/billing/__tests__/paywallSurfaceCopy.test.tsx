// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }), signOut: async () => {} },
  }),
}));
(globalThis as { React?: typeof React }).React = React;
import ProLockScreen from "../ProLockScreen";
import ProUpgradeScreen from "../ProUpgradeScreen";

afterEach(cleanup);

// One component, several surfaces: the risk of that is a surface inheriting another's copy. Each of these asserts the
// words that belong to that surface and the words that belong to its neighbour, so a wrong prop fails here rather than
// in front of a reader (main, 15 Dec, after seeing the tracker's title under the jobs chrome).
it("the tracker lock says it unlocks the tracker", () => {
  render(<ProLockScreen kind="tracker" />);
  const el = screen.getByTestId("pro-lock-screen");
  expect(el.textContent).toContain("Unlock application tracker");
  expect(el.textContent).toContain("save jobs, track interview stages");
  expect(el.textContent).not.toContain("3D job radar");
  expect(el.textContent).not.toContain("Full Job Details");
});

it("the radar lock says it unlocks the radar", () => {
  render(<ProLockScreen kind="radar" />);
  const el = screen.getByTestId("pro-lock-screen");
  expect(el.textContent).toContain("Unlock the 3D job radar");
  expect(el.textContent).not.toContain("application tracker");
});

it("the jobs surfaces keep their own titles", () => {
  render(<ProUpgradeScreen title="Unlock Full Job Details" subtitle="Upgrade to see verified employer names." />);
  let el = screen.getByTestId("pro-upgrade-screen");
  expect(el.textContent).toContain("Unlock Full Job Details");
  expect(el.textContent).not.toContain("tracker");
  cleanup();
  render(<ProUpgradeScreen title="Unlock all filters" subtitle="Category is free." />);
  el = screen.getByTestId("pro-upgrade-screen");
  expect(el.textContent).toContain("Unlock all filters");
  expect(el.textContent).toContain("Category is free.");
  expect(el.textContent).not.toContain("tracker");
});
