// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockHandleProCheckout = vi.fn();
const mockGetSession = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...args: any[]) => mockHandleProCheckout(...args),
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

describe("where a completed payment from the demo goes", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  const DEMO_RETURN = "/demo?category=engineering&phase=post_pricing";

  function mountAt(search: string) {
    (window as any).location = { href: `http://localhost:3000/pricing${search}`, pathname: "/pricing", search };
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    sessionStorage.clear();
    mockHandleProCheckout.mockReset();
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "demo-user" } } } });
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

  async function mountAndBuyMonthly() {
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
    expect(buy).toBeTruthy();
    await act(async () => {
      buy!.click();
      await Promise.resolve();
    });
  }

  it("demo checkout opens preferences and preserves the destination", async () => {
    mountAt(`?next=${encodeURIComponent(DEMO_RETURN)}&demo=1`);
    await mountAndBuyMonthly();

    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
    const target = mockHandleProCheckout.mock.calls[0][0].redirectTarget as string;
    expect(target).toBe("/onboarding?paidSetup=1&next=%2Fjobs");
  });

  it("demo return opens preferences with the correct next page", async () => {
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}&demo=1`);
    await mountAndBuyMonthly();

    const target = mockHandleProCheckout.mock.calls[0][0].redirectTarget as string;
    expect(target).toBe("/onboarding?paidSetup=1&next=%2Fjobs%3Fid%3Djob-7");
  });

  it("ordinary checkout opens preferences and keeps the job", async () => {
    // No demo marker: this is the paywall from the feed, where the reader is already onboarded.
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}`);
    await mountAndBuyMonthly();

    expect(mockHandleProCheckout.mock.calls[0][0].redirectTarget).toBe("/onboarding?paidSetup=1&next=%2Fjobs%3Fid%3Djob-7");
  });

  it("a buyer from the profile page keeps it as the destination", async () => {
    mountAt(`?next=${encodeURIComponent("/profile")}`);
    await mountAndBuyMonthly();

    expect(mockHandleProCheckout.mock.calls[0][0].redirectTarget).toBe("/onboarding?paidSetup=1&next=%2Fprofile");
  });

  it.each(["", `?next=${encodeURIComponent("/applications")}`, `?next=${encodeURIComponent("//evil.test/profile")}`])(
    "an arrival with %s still ends on /jobs",
    async (search) => {
      mountAt(search);
      await mountAndBuyMonthly();

      expect(mockHandleProCheckout.mock.calls[0][0].redirectTarget).toBe("/onboarding?paidSetup=1&next=%2Fjobs");
    },
  );
});
