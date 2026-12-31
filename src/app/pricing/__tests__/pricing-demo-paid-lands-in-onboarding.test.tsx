// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const checkoutCalls: any[] = [];
const subscriptionCalls: any[] = [];
const mockGetSession = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/billing/razorpay", () => ({
  openRazorpayCheckout: (options: any) => {
    checkoutCalls.push(options);
    return Promise.resolve();
  },
  openRazorpaySubscription: (options: any) => {
    subscriptionCalls.push(options);
    return Promise.resolve();
  },
  CHECKOUT_FAILURE_CODES: {},
  loadRazorpayScript: async () => true,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: vi.fn(), auth: { getSession: mockGetSession } }),
}));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));

vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

// The reader here has paid before, so Buy opens the checkout with no spin and no code: the gate has its own cells.
vi.mock("@/lib/billing/ownedPlan", async (original) => ({
  ...(await original<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () => ({ status: "none", plan: null, expiresAt: null, paidBefore: true }),
}));

import PricingPage from "../page";

describe("Confirmed payments open preferences before jobs", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  function mountAt(search: string) {
    (window as any).location = { href: `http://localhost:3000/pricing${search}`, pathname: "/pricing", search };
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    sessionStorage.clear();
    checkoutCalls.length = 0;
    subscriptionCalls.length = 0;
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "demo-user", email: "d@example.com" } } } });
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false });
    originalLocation = window.location;
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    (window as any).location = originalLocation;
    process.env.NEXT_PUBLIC_BILLING_ENABLED = originalBillingEnv;
    vi.restoreAllMocks();
  });

  /** Click Buy, then confirm the payment through the mocked gateway's success callback. */
  async function buyAndConfirm() {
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
    const buy = container.querySelector("button[data-plan-code='monthly']") as HTMLButtonElement | null;
    expect(buy, "the monthly Buy control is on the page").toBeTruthy();
    await act(async () => {
      buy!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const opened = checkoutCalls.at(-1) ?? subscriptionCalls.at(-1);
    expect(opened, "a checkout was opened with the gateway").toBeTruthy();
    expect(typeof opened.onSuccess, "the gateway was given a success callback").toBe("function");
    await act(async () => {
      opened.onSuccess();
      await Promise.resolve();
    });
  }

  it("demo checkout opens preferences and preserves the destination", async () => {
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}&demo=1`);
    await buyAndConfirm();

    const href = (window.location as any).href as string;
    // The handler assigns a path, not an origin: this is the URL the browser is told to load next.
    expect(href).toBe("/onboarding?paidSetup=1&next=%2Fjobs%3Fid%3Djob-7");
  });

  it("demo return opens preferences with the correct next page", async () => {
    mountAt("?demo=1");
    await buyAndConfirm();
    expect((window.location as any).href).toBe("/onboarding?paidSetup=1&next=%2Fjobs");
  });

  it("ordinary checkout opens preferences and keeps the job", async () => {
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}`);
    await buyAndConfirm();

    expect((window.location as any).href).toBe("/onboarding?paidSetup=1&next=%2Fjobs%3Fid%3Djob-7");
  });

  it("checkout without a destination opens preferences before the feed", async () => {
    mountAt("");
    await buyAndConfirm();
    expect((window.location as any).href).toBe("/onboarding?paidSetup=1&next=%2Fjobs");
  });
});
