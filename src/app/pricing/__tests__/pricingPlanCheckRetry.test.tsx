// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A failed plan check is not evidence that the reader owns nothing.
//
// Evidence (PostHog, 31 Dec 2026): pricing_entitlement_unavailable fired 11 times in 48h, 3 that day. Replay
// 01a2cb83-e7d7-73de-9ab8-9dc64a4529d3: http_401 26 ms after signup_completed on /pricing, then four Buy presses
// refused with payment_click_blocked/discount_required - a paying reader pushed back behind the spin wheel as a
// first-time buyer, for good, until a reload.
//
// Two things have to hold: the read gets one retry, refreshing the session first when the failure is a 401; and while
// the state is "error" the click is no longer pre-blocked, so the server's OFFER_REQUIRED refusal is what opens the
// drawer, exactly as it does for any other refusal.

const mockHandleProCheckout = vi.fn();
const mockGetSession = vi.fn();
const mockRefreshSession = vi.fn();
const mockGetProAccessStatus = vi.fn();
const mockFrom = vi.fn();

vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...args: any[]) => mockHandleProCheckout(...args),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: mockFrom,
    auth: {
      getSession: mockGetSession,
      refreshSession: mockRefreshSession,
    },
  }),
}));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));

vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));

vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

const mockGetOwnedPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/ownedPlan", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/billing/ownedPlan")>();
  return { ...orig, getOwnedPlan: (...a: any[]) => mockGetOwnedPlan(...a) };
});

import PricingPage from "../page";

describe("a failed plan check does not re-gate a paying reader", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    sessionStorage.clear();
    mockHandleProCheckout.mockReset();
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "fixture-user" }, access_token: "stale-token" } } });
    mockRefreshSession.mockReset();
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false });
    mockGetOwnedPlan.mockReset();
    mockFrom.mockReset().mockReturnValue({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    });

    originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { href: "http://localhost:3000/pricing", pathname: "/pricing", search: "" };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    container.remove();
    (window as any).location = originalLocation;
    process.env.NEXT_PUBLIC_BILLING_ENABLED = originalBillingEnv;
  });

  const settle = async () => {
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it("retries once with the refreshed session when the first read is a 401", async () => {
    mockGetOwnedPlan
      .mockResolvedValueOnce({ status: "error", plan: null, expiresAt: null, failure: "http_401" })
      .mockResolvedValueOnce({ status: "none", plan: null, expiresAt: null, paidBefore: true });
    mockRefreshSession.mockResolvedValue({ data: { session: { user: { id: "fixture-user" }, access_token: "fresh-token" } } });

    await settle();

    expect(mockGetOwnedPlan).toHaveBeenCalledTimes(2);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
    expect(mockGetOwnedPlan.mock.calls[1][0]).toBe("fresh-token");
    // The reader who paid before is not shown the failed-check line, because the second read answered.
    expect(container.querySelector('[data-testid="pricing-plan-check-failed"]')).toBeNull();
  });

  it("does not refresh a read that failed for a reason a refresh cannot fix", async () => {
    mockGetOwnedPlan.mockResolvedValue({ status: "error", plan: null, expiresAt: null, failure: "http_500" });

    await settle();

    expect(mockGetOwnedPlan).toHaveBeenCalledTimes(2);
    expect(mockRefreshSession).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="pricing-plan-check-failed"]')).toBeTruthy();
  });

  it("lets the Buy press through while the state is error, instead of opening the wheel", async () => {
    mockGetOwnedPlan.mockResolvedValue({ status: "error", plan: null, expiresAt: null, failure: "http_401" });
    mockRefreshSession.mockResolvedValue({ data: { session: null } });

    await settle();

    const buy = container.querySelector<HTMLButtonElement>('button[data-plan-code="weekly"]')!;
    expect(buy.disabled).toBe(false);
    await act(async () => {
      buy.click();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // The old page refused this press with payment_click_blocked/discount_required and dispatched cm:try-luck.
    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
  });

  it("still gates a reader the server says owns nothing and has not paid", async () => {
    mockGetOwnedPlan.mockResolvedValue({ status: "none", plan: null, expiresAt: null, paidBefore: false });

    await settle();

    const tryLuck = vi.fn();
    document.addEventListener("cm:try-luck", tryLuck);
    const buy = container.querySelector<HTMLButtonElement>('button[data-plan-code="weekly"]')!;
    await act(async () => {
      buy.click();
      await Promise.resolve();
    });
    document.removeEventListener("cm:try-luck", tryLuck);

    expect(tryLuck).toHaveBeenCalledTimes(1);
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
  });
});
