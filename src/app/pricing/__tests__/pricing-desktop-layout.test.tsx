// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Desktop pricing (owner, 29 Dec): at lg+ the three plans sit side by side, the picker is not drawn, the 98% line is
// read before the plans, and "No code? Try your luck" is gone. Below lg the one-card picker layout stays.
const owned = vi.hoisted(() => ({ plan: null as string | null }));
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn(), openRazorpaySubscription: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { user: { id: "fixture-user" }, access_token: "t" } } }) } }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/billing/PricingOffer", () => ({ default: () => null }));
vi.mock("@/components/billing/UnconfirmedOrdersNotice", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/lib/billing/ownedPlan", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () =>
    owned.plan ? { status: "owned", plan: owned.plan, expiresAt: "2027-01-17T00:00:00Z" } : { status: "none", plan: null, expiresAt: null },
}));

import PricingPage from "../page";

const PROOF = "It takes 98% of our users 3 months to find their dream job";
const IDS = ["weekly", "monthly", "quarterly"] as const;

describe("pricing page on desktop", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };
  const mount = async (plan: string | null = null) => {
    owned.plan = plan;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(createElement(PricingPage)); });
    for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
  };
  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
  });
  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    process.env = { ...env };
  });
  const card = (id: string) => container.querySelector<HTMLElement>(`[data-plan-card="${id}"]`)!;
  const button = (id: string) => card(id).querySelector<HTMLButtonElement>("button[data-plan-code]")!;
  const claim = () =>
    act(async () => {
      document.dispatchEvent(new CustomEvent("cm:offer-claimed", { detail: { offer: 40, firstMonth: 479, regular: 799, offerId: "off_1" } }));
    });

  it("draws every card at lg+ and hides the picker there, with Monthly still preselected", async () => {
    await mount();
    for (const id of IDS) expect(card(id).className.split(" ")).toContain("lg:flex");
    const picker = container.querySelector('[data-testid="mobile-plan-picker"]')!;
    expect(picker.className.split(" ")).toContain("lg:hidden");
    expect(picker.querySelector<HTMLInputElement>("input:checked")!.value).toBe("monthly");
  });

  it("shows on each desktop card exactly the figures the picker shows below lg", async () => {
    await mount();
    for (const id of IDS) {
      const label = container.querySelector(`input[value="${id}"]`)!.closest("label")!;
      const [, perDay, price] = Array.from(label.querySelectorAll("span")).map((s) => s.textContent);
      const desktop = card(id).querySelector('[data-testid="pricing-desktop-price"]')!;
      expect(desktop.textContent).toBe(`${price}${perDay}`);
    }
  });

  it("an offer replaces those figures on all three cards, and its expiry brings them back", async () => {
    await mount();
    await claim();
    expect(container.querySelector('[data-testid="pricing-desktop-price"]')).toBeNull();
    expect(IDS.map((id) => button(id).textContent)).toEqual(["Buy Weekly \u00B7 ₹299", "Buy Monthly \u00B7 ₹479", "Buy Quarterly \u00B7 ₹1,079"]);
    await act(async () => { document.dispatchEvent(new CustomEvent("cm:offer-expired")); });
    expect(container.querySelectorAll('[data-testid="pricing-desktop-price"]')).toHaveLength(3);
    expect(IDS.map((id) => button(id).textContent)).toEqual(["Buy Weekly", "Buy Monthly", "Buy Quarterly"]);
  });

  it("states the owned, included and upgrade plans side by side, with or without an offer", async () => {
    await mount("monthly");
    const states = () => IDS.map((id) => [button(id).textContent, button(id).disabled]);
    const want = [["Included in your plan", true], ["Your current plan", true], ["Upgrade", false]];
    expect(states()).toEqual(want);
    await claim();
    expect(states()).toEqual(want);
  });

  it("puts the 98% line in the heading block, once, unchanged, with its target icon", async () => {
    await mount();
    const lines = Array.from(container.querySelectorAll('[data-testid="pricing-proof-line"]'));
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toBe(PROOF);
    expect(container.textContent!.split(PROOF)).toHaveLength(2);
    expect(lines[0].closest("header")!.querySelector("h1")!.textContent).toBe("Plans and pricing");
    expect(lines[0].querySelectorAll("svg circle")).toHaveLength(3);
  });

  it("has no 'No code? Try your luck' line, even when the drawer says the reader is eligible", async () => {
    await mount();
    await act(async () => { document.dispatchEvent(new CustomEvent("cm:offer-eligible", { detail: { eligible: true } })); });
    expect(container.textContent).not.toContain("No code?");
    expect(container.textContent).not.toContain("Try your luck");
  });
});
