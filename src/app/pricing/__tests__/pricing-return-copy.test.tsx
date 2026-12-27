// @vitest-environment jsdom
/**
 * What the payment screen tells a reader about where they came from (16 Dec).
 *
 * The line was shown for any ?next=, so a brand-new account the paid gate sends to
 * /pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs was told it "came here from a job" and that paying took it
 * "straight back to it", when onboarding comes first. The job line now shows only for a job path; every other
 * arrival gets a line that promises access without inventing a route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn() }));
// A signed-in reader and a guest get different lines (20 Dec), so the session is settable per test.
let sessionUser: { id: string; email: string } | null = null;
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: vi.fn(),
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: sessionUser ? { user: sessionUser, access_token: "t" } : null },
      })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: vi.fn(async () => ({ isPro: false })) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

import PricingPage from "../page";

const line = () => screen.getByTestId("pricing-return-to-job").textContent ?? "";

beforeEach(() => {
  sessionUser = null;
  window.history.replaceState({}, "", "/pricing");
});
afterEach(cleanup);

describe("the return line on the payment screen", () => {
  it("tells a signed-in reader who came from a job that paying returns them to it", async () => {
    sessionUser = { id: "u-1", email: "reader@example.com" };
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3Fid%3Dfx-1");
    render(createElement(PricingPage));
    await act(async () => {});
    expect(line()).toContain("You came here from a job");
    expect(line()).toContain("straight back to it");
  });

  // Live, 20 Dec 2026: a signed-out reader who tapped a job in the demo read "Once the payment is confirmed you go
  // straight back to it, unlocked" - a return to an account they do not have. The guest line names the account first.
  it("does not promise a signed-out reader a return to a job on an account they do not have", async () => {
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3Fid%3Dfx-1");
    render(createElement(PricingPage));
    await act(async () => {});
    expect(line()).toContain("You came here from a job");
    expect(line()).toContain("Sign in or create an account first");
    expect(line()).not.toContain("straight back to it, unlocked");
  });

  it("does not tell a reader the paid gate sent from onboarding that they came from a job", () => {
    window.history.replaceState({}, "", "/pricing?next=%2Fonboarding%3Fnext%3D%252Fjobs");
    render(createElement(PricingPage));
    expect(line()).not.toContain("came here from a job");
    expect(line()).toContain("pick up where you left off");
  });

  it("does not call the feed a job", () => {
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3FpostDemo%3Dopen");
    render(createElement(PricingPage));
    expect(line()).not.toContain("came here from a job");
  });

  it("says nothing about where they came from when the arrival carried no next", () => {
    render(createElement(PricingPage));
    expect(screen.queryByTestId("pricing-return-to-job")).toBeNull();
  });
});
