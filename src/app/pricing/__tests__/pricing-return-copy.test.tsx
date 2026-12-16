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
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: vi.fn(), auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } }),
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
  window.history.replaceState({}, "", "/pricing");
});
afterEach(cleanup);

describe("the return line on the payment screen", () => {
  it("tells a reader who came from a job that paying returns them to it", () => {
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3Fid%3Dfx-1");
    render(createElement(PricingPage));
    expect(line()).toContain("You came here from a job");
    expect(line()).toContain("straight back to it");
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
