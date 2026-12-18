// @vitest-environment jsdom
// Owner, 18 Dec (analytics spec item 7): the Buy click says which plan was pressed, which plan the page had selected
// at that moment, and which surface it happened on - the click alone cannot tell those apart.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

const mockHandleProCheckout = vi.fn();
const mockGetSession = vi.fn();
const mockFrom = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...args: any[]) => mockHandleProCheckout(...args),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: mockFrom, auth: { getSession: mockGetSession } }),
}));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement("div", { "data-testid": "app-shell" }, children),
}));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const upgradeClicks = () => ph.phCapture.mock.calls.filter(([event]) => event === "upgrade_clicked");

describe("pricing: what an upgrade click says about the plan and the surface", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  beforeEach(() => {
    sessionStorage.clear();
    Object.values(ph).forEach((f) => f.mockReset());
    mockHandleProCheckout.mockReset();
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "buyer-user" } } } });
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false, isDefinitive: true });
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { href: "http://localhost:3000/pricing", pathname: "/pricing", search: "" };
  });

  afterEach(() => {
    if (root) {
      act(() => { root?.unmount(); });
      root = null;
    }
    container?.remove();
    container = null;
    (window as any).location = originalLocation;
    process.env.NEXT_PUBLIC_BILLING_ENABLED = originalBillingEnv;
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

  const buy = (planId: string) =>
    container!.querySelector(`button[data-plan-code='${planId}']`) as HTMLButtonElement;

  it("names the plan pressed, the plan the page had selected, and the pricing surface", async () => {
    await mountPage();
    // The page opens with monthly selected, so pressing the weekly card is the case the two properties have to tell
    // apart: plan is what was clicked, plan_shown is what the page was showing at that instant.
    await act(async () => { buy("weekly").click(); });

    const clicks = upgradeClicks();
    expect(clicks.length, "one click, one event").toBe(1);
    expect(clicks[0][1]).toMatchObject({ plan: "weekly", plan_shown: "monthly", surface: "pricing" });
  });

  it("follows the page's selection, not the button that was pressed", async () => {
    await mountPage();
    const picker = container!.querySelector('input[name="mobile-plan"][value="weekly"]') as HTMLInputElement;
    expect(picker, "the mobile picker is the page's own plan state").toBeTruthy();
    await act(async () => { picker.click(); });

    await act(async () => { buy("monthly").click(); });

    const clicks = upgradeClicks();
    expect(clicks.length, "one click, one event").toBe(1);
    // Pressed monthly while the page had weekly selected: a property copied from the clicked card would say monthly.
    expect(clicks[0][1]).toMatchObject({ plan: "monthly", plan_shown: "weekly", surface: "pricing" });
  });
});
