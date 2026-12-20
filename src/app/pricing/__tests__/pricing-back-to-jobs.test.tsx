// @vitest-environment jsdom
/**
 * The way back to the feed without paying (main, 15 Dec).
 *
 * The demo hands the reader to /pricing as the last step of the funnel. The page carried ?next but rendered nothing
 * that followed it - no back arrow, and the only jobs link was plain /jobs - so a reader who had just seen the tour
 * and the plans had no obvious way back to the feed the funnel depends on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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

beforeEach(() => {
  window.history.replaceState({}, "", "/pricing");
});
afterEach(cleanup);

describe("the way back to the feed", () => {
  it("offers Back to jobs even when the arrival carried no next", () => {
    render(createElement(PricingPage));
    const back = screen.getByTestId("pricing-back-to-jobs");
    expect(back.getAttribute("href")).toBe("/jobs");
    expect(back.textContent).toContain("Back to jobs");
  });

  it("follows next when the arrival carried one, so the reader lands where they came from", () => {
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3FpostDemo%3Dopen");
    render(createElement(PricingPage));
    expect(screen.getByTestId("pricing-back-to-jobs").getAttribute("href")).toBe("/jobs?postDemo=open");
  });

  it("goes back to the list, not to the job the reader tapped", () => {
    // Owner, 20 Dec 2026: tapped a card, landed on pricing, tapped Back to jobs, and got that job's detail instead of
    // the feed. ?next carries the job path because a payment returns to it; back must not honour the id.
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3Fid%3D8b1c2f0e-1111-4222-8333-944455556666");
    render(createElement(PricingPage));
    const back = screen.getByTestId("pricing-back-to-jobs");
    expect(back.getAttribute("href")).toBe("/jobs");
    expect(back.getAttribute("href")).not.toContain("id=");
  });

  it("keeps the reader's filters on the way back and still drops the job", () => {
    window.history.replaceState(
      {},
      "",
      "/pricing?next=%2Fjobs%3Fcategory%3Dfinance%26location%3DPune%26id%3D8b1c2f0e-1111-4222-8333-944455556666"
    );
    render(createElement(PricingPage));
    const href = screen.getByTestId("pricing-back-to-jobs").getAttribute("href") || "";
    expect(href).toContain("category=finance");
    expect(href).toContain("location=Pune");
    expect(href).not.toContain("id=");
  });

  it("tells the feed this arrival is a return, so it can put the reader back where they were", () => {
    // The feed saves its rows and offset on the way out, tagged on the history entry this navigation replaces. A Link
    // is a push, so the control itself has to say the next arrival is a return (owner, 20 Dec 2026).
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3Fid%3D8b1c2f0e-1111-4222-8333-944455556666");
    sessionStorage.clear();
    render(createElement(PricingPage));
    fireEvent.click(screen.getByTestId("pricing-back-to-jobs"));
    expect(sessionStorage.getItem("cm_feed_return_v1")).toBeTruthy();
  });
});
