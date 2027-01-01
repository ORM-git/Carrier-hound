// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Session 01a2c9cb-f8b9-7ca3-bb44-7642540f1532 (31 Dec 2026): 4 cycles and 36 clicks between /resume and /pricing.
// The resume gate sent a Free reader to /pricing, /pricing said "once the payment is confirmed you pick up where you
// left off", and the app shell still offered Resume - so the reader went back and was bounced again. The gate now
// names itself, and /pricing prints a line for it instead of the generic one.

const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mockReplace, push: vi.fn(), prefetch: vi.fn() }) }));

const mockGetOwnedPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/ownedPlan", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/billing/ownedPlan")>();
  return { ...orig, getOwnedPlan: (...a: any[]) => mockGetOwnedPlan(...a) };
});
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn(), openRazorpaySubscription: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }), refreshSession: async () => ({ data: { session: null } }) } }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";
import RedirectToPricing from "@/components/billing/RedirectToPricing";

describe("the resume gate names itself on /pricing", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    mockGetOwnedPlan.mockReset().mockResolvedValue({ status: "none", plan: null, expiresAt: null, paidBefore: false });
    originalLocation = window.location;
    delete (window as any).location;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    container.remove();
    (window as any).location = originalLocation;
    process.env.NEXT_PUBLIC_BILLING_ENABLED = originalBillingEnv;
    mockReplace.mockReset();
  });

  const mountAt = async (search: string) => {
    (window as any).location = { href: `http://localhost:3000/pricing${search}`, pathname: "/pricing", search };
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it("prints the resume line when the resume gate sent the reader", async () => {
    await mountAt("?next=%2Fresume&from=resume");
    const line = container.querySelector('[data-testid="pricing-return-to-job"]');
    expect(line?.textContent).toBe("Resume tools are part of Pro. Pick a plan below and the resume page opens with it.");
  });

  it("keeps the generic line for a return path that is not the resume gate", async () => {
    await mountAt("?next=%2Fresume");
    const line = container.querySelector('[data-testid="pricing-return-to-job"]');
    expect(line?.textContent).toBe("Once the payment is confirmed you pick up where you left off.");
  });

  it("the redirect carries the reason", async () => {
    (window as any).location = { href: "http://localhost:3000/resume", pathname: "/resume", search: "" };
    await act(async () => {
      root!.render(createElement(RedirectToPricing, { next: "/resume", from: "resume" }));
      await Promise.resolve();
    });
    expect(mockReplace).toHaveBeenCalledWith("/pricing?next=%2Fresume&from=resume");
  });
});
