// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockHandleProCheckout = vi.fn();
const mockOpenRazorpaySubscription = vi.fn();
const mockGetSession = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...args: any[]) => mockHandleProCheckout(...args),
  openRazorpaySubscription: (...args: any[]) => mockOpenRazorpaySubscription(...args),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: mockGetSession,
    },
  }),
}));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));

vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) =>
    createElement("div", { "data-testid": "app-shell" }, children),
}));

vi.mock("@/components/Footer", () => ({
  default: () => null,
}));

vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({
  BreadcrumbJsonLd: () => null,
}));

vi.mock("react-toastify", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

// The reader here has paid before, so Buy opens the checkout with no spin and no code: the gate has its own cells.
vi.mock("@/lib/billing/ownedPlan", async (original) => ({
  ...(await original<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () => ({ status: "none", plan: null, expiresAt: null, paidBefore: true }),
}));

import PricingPage from "../page";
import { PLAN_PRICING } from "@/config/plans";
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

describe("Pricing Page Auto-Renew Subscription Permutations & Lock Behavior", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    mockHandleProCheckout.mockReset();
    mockOpenRazorpaySubscription.mockReset();
    mockGetSession.mockReset().mockResolvedValue({
      data: {
        session: {
          user: { id: "user_123", email: "user@example.com" },
          access_token: "mock_token",
        },
      },
    });
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false });

    originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = {
      href: "http://localhost:3000/pricing",
      pathname: "/pricing",
      search: "",
    };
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
    process.env = { ...originalEnv };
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

  it("keeps all plan buttons disabled when NEXT_PUBLIC_BILLING_ENABLED is off", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "false";
    delete process.env.NEXT_PUBLIC_AUTORENEW_ENABLED;

    await mountPage();

    const upgradeButtons = container
      ? Array.from(container.querySelectorAll("button")).filter((btn) =>
          btn.textContent?.trim().includes("Upgrade")
        )
      : [];
    expect(upgradeButtons.length).toBeGreaterThanOrEqual(3);

    for (const btn of upgradeButtons) {
      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute("aria-disabled")).toBe("true");
      await act(async () => {
        btn.click();
      });
      expect(mockHandleProCheckout).not.toHaveBeenCalled();
      expect(mockOpenRazorpaySubscription).not.toHaveBeenCalled();
    }
  });

  it("calls handleProCheckout prepaid flow when BILLING is on and AUTORENEW is off", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";

    await mountPage();

    const monthlyButton = container?.querySelector(
      'button[data-plan-code="monthly"]'
    ) as HTMLButtonElement | null;
    expect(monthlyButton).not.toBeNull();
    expect(monthlyButton?.disabled).toBe(false);

    await act(async () => {
      monthlyButton?.click();
    });

    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
    expect(mockHandleProCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        planCode: "monthly",
        redirectTarget: "/onboarding?paidSetup=1&next=%2Fjobs",
      })
    );
    expect(mockOpenRazorpaySubscription).not.toHaveBeenCalled();
  });

  it("the press on Buy is the consent when AUTORENEW is on: the sentence stands above it and there is no box", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    await mountPage();

    const card = container!.querySelector('[data-plan-card="monthly"]')!;
    const button = card.querySelector<HTMLButtonElement>('button[data-plan-code="monthly"]')!;
    const sentence = card.querySelector('[data-testid="autorenew-consent-sentence"]')!;
    expect(sentence.textContent).toBe(
      "By tapping Buy, you authorize Career Monke to charge ₹499 every month, up to 12 cycles, until cancelled. Cancel anytime from Settings."
    );
    expect(sentence.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container!.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(button.disabled).toBe(false);

    await act(async () => button.click());

    expect(mockOpenRazorpaySubscription).toHaveBeenCalledTimes(1);
    expect(mockOpenRazorpaySubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        planCode: "monthly",
        redirectTarget: "/onboarding?paidSetup=1&next=%2Fjobs",
        consent: { agreed: true, version: "2026-12-autorenew-buy-press-v1", timestamp: expect.any(String), recurring_paise: 49900 },
      })
    );
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
  });

  /* All three plans open their own subscription when the flag is on (owner, 30 Dec 2026), so the weekly card is no
     longer the prepaid exception. The property the flag-off state protects is asserted beside it: with the flag off,
     weekly still reaches the prepaid path exactly as it did before, which is what every reader between now and the
     flag going on depends on. */
  it("sends weekly to its own subscription when AUTORENEW is on, and to the prepaid path when it is off", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    await mountPage();

    const weeklyButton = container?.querySelector(
      'button[data-plan-code="weekly"]'
    ) as HTMLButtonElement | null;
    expect(weeklyButton).not.toBeNull();
    expect(weeklyButton?.disabled).toBe(false);

    await act(async () => {
      weeklyButton?.click();
    });

    expect(mockOpenRazorpaySubscription).toHaveBeenCalledTimes(1);
    expect(mockOpenRazorpaySubscription).toHaveBeenCalledWith(
      expect.objectContaining({ planCode: "weekly" })
    );
    expect(mockHandleProCheckout).not.toHaveBeenCalled();

    // Flag off: the same card, the same click, the prepaid order path - unchanged.
    mockOpenRazorpaySubscription.mockClear();
    mockHandleProCheckout.mockClear();
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    await mountPage();
    const prepaidWeekly = container?.querySelector(
      'button[data-plan-code="weekly"]'
    ) as HTMLButtonElement | null;
    expect(prepaidWeekly?.disabled).toBe(false);
    await act(async () => {
      prepaidWeekly?.click();
    });
    expect(mockHandleProCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ planCode: "weekly" })
    );
    expect(mockOpenRazorpaySubscription).not.toHaveBeenCalled();
  });

  it("holds lock while subscription checkout is pending and re-enables on dismissal", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    let capturedOptions: any = null;
    mockOpenRazorpaySubscription.mockImplementation((opts: any) => {
      capturedOptions = opts;
      return new Promise<void>(() => {}); // Stays pending
    });

    await mountPage();

    const monthlyButton = container?.querySelector(
      'button[data-plan-code="monthly"]'
    ) as HTMLButtonElement | null;
    const weeklyButton = container?.querySelector(
      'button[data-plan-code="weekly"]'
    ) as HTMLButtonElement | null;
    const quarterlyButton = container?.querySelector(
      'button[data-plan-code="quarterly"]'
    ) as HTMLButtonElement | null;

    // First click initiates subscription checkout
    await act(async () => {
      monthlyButton?.click();
    });

    expect(mockOpenRazorpaySubscription).toHaveBeenCalledTimes(1);
    expect(monthlyButton?.disabled).toBe(true);
    expect(weeklyButton?.disabled).toBe(true);
    expect(quarterlyButton?.disabled).toBe(true);

    // Second click on any button while locked must do nothing
    await act(async () => {
      weeklyButton?.click();
    });
    expect(mockOpenRazorpaySubscription).toHaveBeenCalledTimes(1);

    // Terminal callback (e.g. user dismisses modal) releases lock
    await act(async () => {
      capturedOptions?.onDismiss?.();
    });

    expect(monthlyButton?.disabled).toBe(false);
    expect(weeklyButton?.disabled).toBe(false);
    expect(quarterlyButton?.disabled).toBe(false);
  });

  it("redirects signed-out visitor to login before opening subscription modal", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    mockGetSession.mockResolvedValue({ data: { session: null } });

    await mountPage();

    const monthlyButton = container?.querySelector(
      'button[data-plan-code="monthly"]'
    ) as HTMLButtonElement | null;

    await act(async () => {
      monthlyButton?.click();
    });

    expect(mockOpenRazorpaySubscription).not.toHaveBeenCalled();
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(window.location.href).toBe("/login?returnTo=%2Fpricing");
  });

  // 30 Dec 2026: the policy pages and the Monthly card now state the auto-renewal unconditionally, because Razorpay
  // reviews the live pages and gated copy would show them the prepaid-only page they objected to. What the flag still
  // controls is whether the product can honour it - the checkout and the authorisation sentence - not whether the page says it.
  it("states all three renewals when AUTORENEW is off", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";

    await mountPage();

    const textContent = container?.textContent || "";
    // 30 Dec 2026: all three plans renew, and the page says so in both flag states - the flag governs what the
    // product can do, not what the page says. Every card states its own period, so a card cannot
    // go back to describing a plan as one-time while the FAQ says it renews.
    expect(textContent).toContain("Auto-renews weekly");
    expect(textContent).toContain("Auto-renews monthly");
    expect(textContent).toContain("Auto-renews every 3 months");
    expect(textContent).toContain(`Yes. Weekly renews at ${inr(PLAN_PRICING.weekly.price_inr)} every week, up to 52 cycles`);
    expect(textContent).toContain(`Monthly at ${inr(PLAN_PRICING.monthly.price_inr)} every month, up to 12 cycles`);
    expect(textContent).toContain(`Quarterly at ${inr(PLAN_PRICING.quarterly.price_inr)} every 3 months, up to 4 cycles`);
    expect(textContent).not.toContain("days access");
    expect(textContent).not.toContain("do not renew automatically");
  });

  it("renders the same three renewals when AUTORENEW is on", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    await mountPage();

    const textContent = container?.textContent || "";
    expect(textContent).toContain(`Flat ${inr(PLAN_PRICING.monthly.price_inr)}/mo monthly auto-renew, cancel anytime.`);
    expect(textContent).toContain(inr(PLAN_PRICING.weekly.price_inr));
    expect(textContent).toContain(inr(PLAN_PRICING.monthly.price_inr));
    expect(textContent).toContain(inr(PLAN_PRICING.quarterly.price_inr));
    expect(textContent).toContain("Auto-renews weekly");
    expect(textContent).toContain("Auto-renews monthly");
    expect(textContent).toContain("Auto-renews every 3 months");
  });
});
