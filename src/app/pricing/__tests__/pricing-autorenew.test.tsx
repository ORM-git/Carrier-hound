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

/* The consent decision is a single function that both the plan button's disabled prop and handleBuyPlan's early
   return read. This wrapper lets a cell pin the decision to "no" while leaving the button genuinely enabled, which is
   the only way to reach the handler with consent missing: React decides whether to deliver a click from the fiber's
   props, so a button rendered disabled never runs its handler (probe, 20 Dec). */
const decisionOverride = vi.hoisted(() => ({ mayStart: null as boolean | null, needs: null as boolean | null }));

vi.mock("@/lib/billing/autorenewConsent", async () => {
  const actual = await vi.importActual<typeof import("@/lib/billing/autorenewConsent")>(
    "@/lib/billing/autorenewConsent"
  );
  return {
    ...actual,
    needsAutoRenewConsent: (input: Parameters<typeof actual.needsAutoRenewConsent>[0]) =>
      decisionOverride.needs === null ? actual.needsAutoRenewConsent(input) : decisionOverride.needs,
    mayStartAutoRenewCheckout: (input: Parameters<typeof actual.mayStartAutoRenewCheckout>[0]) =>
      decisionOverride.mayStart === null ? actual.mayStartAutoRenewCheckout(input) : decisionOverride.mayStart,
  };
});

import PricingPage from "../page";
import { mayStartAutoRenewCheckout } from "@/lib/billing/autorenewConsent";
import { toast } from "react-toastify";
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
    decisionOverride.mayStart = null;
    decisionOverride.needs = null;
    vi.mocked(toast.error).mockClear();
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

  it("requires auto-renew consent checkbox for monthly plan before pay when AUTORENEW is on", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    await mountPage();

    const monthlyButton = container?.querySelector(
      'button[data-plan-code="monthly"]'
    ) as HTMLButtonElement | null;
    expect(monthlyButton).not.toBeNull();
    // Disabled before consent checkbox is checked
    expect(monthlyButton?.disabled).toBe(true);

    const consentCheckbox = container?.querySelector(
      'input[data-testid="autorenew-consent-checkbox"][data-plan-code="monthly"]'
    ) as HTMLInputElement | null;
    expect(consentCheckbox).not.toBeNull();
    expect(consentCheckbox?.checked).toBe(false);

    // Click checkbox to authorize auto-renewal
    await act(async () => {
      consentCheckbox?.click();
    });
    expect(monthlyButton?.disabled).toBe(false);

    // Now clicking initiates openRazorpaySubscription
    await act(async () => {
      monthlyButton?.click();
    });

    expect(mockOpenRazorpaySubscription).toHaveBeenCalledTimes(1);
    expect(mockOpenRazorpaySubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        planCode: "monthly",
        redirectTarget: "/onboarding?paidSetup=1&next=%2Fjobs",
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

    const weeklyConsent = container?.querySelector(
      'input[data-testid="autorenew-consent-checkbox"][data-plan-code="weekly"]'
    ) as HTMLInputElement | null;
    expect(weeklyConsent).not.toBeNull();
    await act(async () => {
      weeklyConsent?.click();
    });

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

    const consentCheckbox = container?.querySelector(
      'input[data-testid="autorenew-consent-checkbox"][data-plan-code="monthly"]'
    ) as HTMLInputElement | null;
    await act(async () => {
      consentCheckbox?.click();
    });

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
    // Each card carries its own authorisation (30 Dec 2026): ticking Monthly does not enable Weekly or Quarterly.
    expect(weeklyButton?.disabled).toBe(true);
    expect(quarterlyButton?.disabled).toBe(true);
  });

  it("redirects signed-out visitor to login before opening subscription modal", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    mockGetSession.mockResolvedValue({ data: { session: null } });

    await mountPage();

    const consentCheckbox = container?.querySelector(
      'input[data-testid="autorenew-consent-checkbox"][data-plan-code="monthly"]'
    ) as HTMLInputElement | null;
    await act(async () => {
      consentCheckbox?.click();
    });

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
  // controls is whether the product can honour it - the checkout and the consent box - not whether the page says it.
  it("states all three renewals when AUTORENEW is off", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";

    await mountPage();

    const textContent = container?.textContent || "";
    // 30 Dec 2026: all three plans renew, and the page says so in both flag states - the flag governs what the
    // product can do (checkout, consent), not what the page says. Every card states its own period, so a card cannot
    // go back to describing a plan as one-time while the FAQ says it renews.
    expect(textContent).toContain("Auto-renews weekly");
    expect(textContent).toContain("Auto-renews monthly");
    expect(textContent).toContain("Auto-renews every 3 months");
    // 30 Dec 2026: the FAQ answers for both buyers, so both halves are pinned here. A cell that checked only the
    // full-price half would let the exception clause be deleted silently, and the exception is the thing a discounted
    // buyer reads.
    expect(textContent).toContain(`At full price, yes: Weekly renews at ${inr(PLAN_PRICING.weekly.price_inr)} every week, up to 52 cycles`);
    expect(textContent).toContain(`Monthly at ${inr(PLAN_PRICING.monthly.price_inr)} every month, up to 12 cycles`);
    expect(textContent).toContain(`Quarterly at ${inr(PLAN_PRICING.quarterly.price_inr)} every 3 months, up to 4 cycles`);
    expect(textContent).toContain(
      "With an offer or promo code, no: it is a one-time purchase, and access ends when the period ends."
    );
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

  /* Money and consent, 20 Dec. The monthly button renders disabled without consent, and React drops clicks on a
     button whose props say disabled - so until now nothing could reach handleBuyPlan's own consent guard, and deleting
     that guard changed no test result. This cell pins the decision to "no" after the button has been genuinely enabled
     by a tick, so the click really runs the handler, and the handler must refuse rather than fall through to the
     prepaid path. Delete the `!mayStartAutoRenewCheckout` early return and this cell fails on handleProCheckout. */
  it("the buy path refuses on the consent decision itself, not only at the button", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    await mountPage();

    const consentCheckbox = container?.querySelector(
      'input[data-testid="autorenew-consent-checkbox"][data-plan-code="monthly"]'
    ) as HTMLInputElement | null;
    await act(async () => {
      consentCheckbox?.click();
    });

    const monthlyButton = container?.querySelector(
      'button[data-plan-code="monthly"]'
    ) as HTMLButtonElement | null;
    expect(monthlyButton?.disabled).toBe(false);

    // The decision now answers "no" while the button stays as rendered (enabled): the handler is reachable.
    decisionOverride.mayStart = false;
    decisionOverride.needs = false;

    await act(async () => {
      monthlyButton?.click();
    });

    expect(mockOpenRazorpaySubscription).not.toHaveBeenCalled();
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Please authorize auto-renewal before subscribing.");
  });

  /* One decision, two doors: the rendered button and the predicate must agree for every plan on the page, with
     consent off and with it on. A row here that disagrees is a divergence, not a cell to adjust. */
  it("keeps the rendered buttons and the consent decision in agreement for every plan", async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";

    await mountPage();

    const read = (ticked: string[]) =>
      ["weekly", "monthly", "quarterly"].map((planCode) => {
        const consent = ticked.includes(planCode);
        const button = container?.querySelector(
          `button[data-plan-code="${planCode}"]`
        ) as HTMLButtonElement | null;
        expect(button).not.toBeNull();
        return {
          planCode,
          rendered: button?.disabled === true,
          decided: !mayStartAutoRenewCheckout({
            planCode,
            isAutoRenewEnabled: true,
            hasOffer: false,
            // The term that decides routing has to be present on every construction of this input - an input that
            // can be built without it is how the consent rule and the money path drifted apart (30 Dec 2026).
            hasPromoCode: false,
            consent,
          }),
        };
      });

    const beforeConsent = read([]);
    expect(beforeConsent.map((row) => [row.planCode, row.rendered])).toEqual([
      ["weekly", true],
      ["monthly", true],
      ["quarterly", true],
    ]);
    for (const row of beforeConsent) expect(row.rendered).toBe(row.decided);

    const consentCheckbox = container?.querySelector(
      'input[data-testid="autorenew-consent-checkbox"][data-plan-code="monthly"]'
    ) as HTMLInputElement | null;
    await act(async () => {
      consentCheckbox?.click();
    });

    const afterConsent = read(["monthly"]);
    expect(afterConsent.map((row) => [row.planCode, row.rendered])).toEqual([
      ["weekly", true],
      ["monthly", false],
      ["quarterly", true],
    ]);
    for (const row of afterConsent) expect(row.rendered).toBe(row.decided);
  });
});
