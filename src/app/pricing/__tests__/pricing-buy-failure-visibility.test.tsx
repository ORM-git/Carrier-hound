// @vitest-environment jsdom
/**
 * A click that lands while a checkout is already open used to be swallowed: no message, no event, nothing.
 * That silence is what produced four Buy clicks in 37 seconds from one person. These tests pin the two
 * visible outcomes - the in-flight button says it is opening the checkout, and a click that still reaches
 * the handler while the lock is held says a checkout is already open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockHandleProCheckout = vi.fn();
const mockGetSession = vi.fn();
const mockGetProAccessStatus = vi.fn();
const mockToastError = vi.fn();
const mockPhCapture = vi.fn();
const mockOpenSubscription = vi.fn();

vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...args: any[]) => mockHandleProCheckout(...args),
  openRazorpaySubscription: (...args: any[]) => mockOpenSubscription(...args),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: vi.fn(),
    auth: { getSession: mockGetSession },
  }),
}));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));

vi.mock("@/lib/analytics/posthog", () => ({
  phCapture: (...args: any[]) => mockPhCapture(...args),
}));

vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) =>
    createElement("div", { "data-testid": "app-shell" }, children),
}));

vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: (...a: any[]) => mockToastError(...a), success: vi.fn(), info: vi.fn() } }));

// The reader here has paid before, so Buy opens the checkout with no spin and no code: the gate has its own cells.
vi.mock("@/lib/billing/ownedPlan", async (original) => ({
  ...(await original<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () => ({ status: "none", plan: null, expiresAt: null, paidBefore: true }),
}));

import PricingPage from "../page";

describe("Buy button: a click always ends in a visible outcome", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;
  const originalAutoRenewEnv = process.env.NEXT_PUBLIC_AUTORENEW_ENABLED;

  beforeEach(() => {
    sessionStorage.clear();
    mockHandleProCheckout.mockReset();
    mockGetSession.mockReset();
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false });
    mockToastError.mockReset();
    mockPhCapture.mockReset();
    mockOpenSubscription.mockReset();
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    delete process.env.NEXT_PUBLIC_AUTORENEW_ENABLED;
    originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { href: "http://localhost:3000/pricing", pathname: "/pricing", search: "" };
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    (window as any).location = originalLocation;
    process.env.NEXT_PUBLIC_BILLING_ENABLED = originalBillingEnv;
    if (originalAutoRenewEnv === undefined) delete process.env.NEXT_PUBLIC_AUTORENEW_ENABLED;
    else process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = originalAutoRenewEnv;
    vi.restoreAllMocks();
  });

  async function mountPage() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  const buy = (plan: string) =>
    container!.querySelector(`button[data-plan-code="${plan}"]`) as HTMLButtonElement;

  it("says 'Opening checkout...' on the clicked plan while the sheet is opening", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { user: { id: "free-user" } } } });
    mockHandleProCheckout.mockImplementation(() => new Promise(() => {}));
    await mountPage();

    await act(async () => {
      buy("weekly").click();
      await Promise.resolve();
    });

    expect(buy("weekly").textContent).toContain("Opening checkout...");
    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
  });

  // 18 Dec: a closed Razorpay window left no trace at all. The funnel showed an order created and then nothing, which
  // is indistinguishable from a silent failure, so dismissal is recorded as its own fact rather than as a failure.
  it("records a dismissed checkout instead of leaving the funnel silent", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { user: { id: "free-user" } } } });
    mockHandleProCheckout.mockImplementation(async (opts: any) => {
      opts.onDismiss();
    });
    await mountPage();

    await act(async () => {
      buy("weekly").click();
      await Promise.resolve();
    });

    expect(mockPhCapture).toHaveBeenCalledWith("checkout_dismissed", {
      plan: "weekly",
      mode: "one_time",
      stage: "checkout",
      source: "pricing",
    });
    // And the lock is released, so the reader can try again.
    expect(mockToastError).not.toHaveBeenCalled();
  });

  // The half that actually broke. 14 Dec's failed checkout was a monthly plan, and the monthly path does not go through
  // handleProCheckout at all - it goes through openRazorpaySubscription, with its own onDismiss. A dismissal test that
  // only drives the one-time path leaves the subscription capture unproven, which is exactly the capture the incident
  // needed. This drives the subscription path: monthly plan, subscription window closed.
  it("records a dismissed subscription checkout with its plan and mode", async () => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockGetSession.mockResolvedValue({ data: { session: { user: { id: "free-user" } } } });
    mockOpenSubscription.mockImplementation(async (opts: any) => {
      opts.onDismiss();
    });
    await mountPage();


    await act(async () => {
      buy("monthly").click();
      await Promise.resolve();
    });

    expect(mockOpenSubscription).toHaveBeenCalledTimes(1);
    // The subscription path, not the one-time one: the monthly plan never reaches handleProCheckout.
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    // The label carries the plan actually bought (30 Dec 2026): a Quarterly dismissal must not read as a Monthly one.
    expect(mockPhCapture).toHaveBeenCalledWith("checkout_dismissed", {
      plan: "monthly",
      mode: "subscription",
      stage: "checkout",
      source: "pricing",
    });
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("tells the user a checkout is already open instead of swallowing the click", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { user: { id: "free-user" } } } });
    mockHandleProCheckout.mockImplementation(() => new Promise(() => {}));
    await mountPage();

    // Two clicks inside the same lock window, before React can disable the button.
    await act(async () => {
      buy("weekly").click();
      buy("weekly").click();
    });

    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith("A checkout is already open. Finish or close it first.");
    expect(mockPhCapture).toHaveBeenCalledWith("payment_click_blocked", {
      reason: "checkout_in_progress",
      plan: "weekly",
    });
  });

  it("reports payment_failed with the hook's code when the checkout reports a failure", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { user: { id: "free-user" } } } });
    mockHandleProCheckout.mockImplementation(async (opts: any) => {
      opts.onFailure("ORDER_RAZORPAY_CONFIG_ERROR", "Payment configuration error");
      opts.onError("Payment configuration error");
    });
    await mountPage();

    await act(async () => {
      buy("weekly").click();
      await Promise.resolve();
    });

    expect(mockPhCapture).toHaveBeenCalledWith("payment_failed", {
      code: "ORDER_RAZORPAY_CONFIG_ERROR",
      plan: "weekly",
      mode: "one_time",
      stage: "checkout",
      source: "pricing",
    });
    expect(mockToastError).toHaveBeenCalledWith("Payment configuration error");
  });
});
