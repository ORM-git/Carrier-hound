// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Plan-lock UI (owner decision 4 Dec): own weekly -> Weekly disabled, Monthly/Quarterly "Upgrade";
// own monthly -> Weekly+Monthly disabled, Quarterly "Upgrade"; own quarterly -> all disabled.
const mockHandleProCheckout = vi.fn();
const mockOpenSubscription = vi.fn();
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...a: any[]) => mockHandleProCheckout(...a),
  openRazorpaySubscription: (...a: any[]) => mockOpenSubscription(...a),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "fixture-user" }, access_token: "fixture-token" } } }),
    },
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
const mockGetOwnedPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/ownedPlan", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/billing/ownedPlan")>();
  return { ...orig, getOwnedPlan: (...a: any[]) => mockGetOwnedPlan(...a) };
});

import PricingPage from "../page";

describe("plan-lock UI", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockHandleProCheckout.mockReset();
    mockOpenSubscription.mockReset();
    mockGetOwnedPlan.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    process.env = { ...env };
  });

  const mount = async (owned: string | null, expiresAt: string | null = "2027-01-01T00:00:00Z") => {
    mockGetOwnedPlan.mockResolvedValue(
      owned
        ? { status: "owned", plan: owned, expiresAt }
        : { status: "none", plan: null, expiresAt: null }
    );
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  const btn = (id: string) => container.querySelector<HTMLButtonElement>(`button[data-plan-code="${id}"]`)!;

  it("owns weekly: Weekly disabled, Monthly and Quarterly show Upgrade", async () => {
    await mount("weekly");
    expect(btn("weekly").disabled).toBe(true);
    expect(btn("weekly").textContent).toBe("Buy Weekly");
    expect(btn("monthly").disabled).toBe(false);
    expect(btn("monthly").textContent).toBe("Upgrade");
    expect(btn("quarterly").disabled).toBe(false);
    expect(btn("quarterly").textContent).toBe("Upgrade");
  });

  it("owns monthly: Weekly and Monthly disabled, Quarterly shows Upgrade", async () => {
    await mount("monthly");
    expect(btn("weekly").disabled).toBe(true);
    expect(btn("monthly").disabled).toBe(true);
    expect(btn("quarterly").disabled).toBe(false);
    expect(btn("quarterly").textContent).toBe("Upgrade");
  });

  it("owns quarterly: all three disabled", async () => {
    await mount("quarterly");
    expect(btn("weekly").disabled).toBe(true);
    expect(btn("monthly").disabled).toBe(true);
    expect(btn("quarterly").disabled).toBe(true);
  });

  it("owns nothing: all buttons buyable with normal labels", async () => {
    await mount(null);
    expect(btn("weekly").disabled).toBe(false);
    expect(btn("weekly").textContent).toBe("Buy Weekly");
    expect(btn("monthly").textContent).toBe("Buy Monthly");
    expect(btn("quarterly").textContent).toBe("Buy Quarterly");
  });

  it("shows the period end the reader already owns", async () => {
    await mount("monthly", "2027-02-03T00:00:00Z");
    const line = container.querySelector('[data-testid="pricing-pro-until"]');
    expect(line?.textContent).toBe("Pro until 3 Feb 2027");
  });

  it("a failed eligibility read says so instead of presenting every plan as buyable", async () => {
    mockGetOwnedPlan.mockResolvedValue({ status: "error", plan: null, expiresAt: null });
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="pricing-plan-check-failed"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="pricing-pro-until"]')).toBeNull();
  });

  it("locked buttons never start checkout", async () => {
    await mount("monthly");
    await act(async () => {
      btn("weekly").click();
      btn("monthly").click();
    });
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(mockOpenSubscription).not.toHaveBeenCalled();
  });
});
