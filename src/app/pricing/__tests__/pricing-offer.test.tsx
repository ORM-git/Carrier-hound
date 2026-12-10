// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Owner's pricing design (5 Dec): mobile per-day framing + spin-to-unlock offer.
// A claimed offer takes 40% off the first period of every plan: weekly 499 -> 299,
// monthly 799 -> 479, quarterly 1,799 -> 1,079.
const mockHandleProCheckout = vi.fn();
const mockOpenSubscription = vi.fn();
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...a: any[]) => mockHandleProCheckout(...a),
  openRazorpaySubscription: (...a: any[]) => mockOpenSubscription(...a),
}));
const mockAuth = vi.hoisted(() => ({ session: null as any }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => ({ data: { session: mockAuth.session } }) } }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const reducedMotion = { matches: true, media: "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };

describe("pricing offer + mobile per-day design", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockHandleProCheckout.mockReset();
    mockOpenSubscription.mockReset();
    mockAuth.session = { user: { id: "fixture-user" } }; // no access_token: guest offer flow
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.paddingTop = "";
    document.documentElement.style.removeProperty("--cm-bar-h");
    vi.useRealTimers();
    process.env = { ...env };
  });

  const spinToWin = async () => {
    // Auto-open after 1200ms, then spin (reduced motion: 1200ms) + 450ms finish delay.
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    const spinBtn = container.querySelector<HTMLButtonElement>("#cmSpinBtn")!;
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
    await act(async () => {
      spinBtn.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
  };

  it("entry shows a choice first: the wheel stays closed until Try your luck", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmTryLuckBtn")!.textContent).toBe("Try your luck");
    expect(container.querySelector("#cmUsePromoBtn")!.textContent).toBe("Use promo code");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
  });

  it("Use promo code closes the choice without opening the wheel and tells the page", async () => {
    const seen = vi.fn();
    document.addEventListener("cm:use-promo", seen);
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmUsePromoBtn")!.click();
    });
    document.removeEventListener("cm:use-promo", seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });

  it("close button dismisses the choice and restores page scroll", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(document.body.style.overflow).toBe("hidden");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmChoiceClose")!.click();
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });

  it("Escape dismisses the choice and restores page scroll", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
    expect(document.body.classList.contains("cm-locked")).toBe(false);
  });

  it("Escape does not close the wheel once Try your luck has opened it", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
  });

  it("the choice auto-opens at most once per session", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    act(() => root?.unmount());
    container.remove();
    document.body.style.overflow = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });

  it("mobile tabs show per-day price and total derived from plan config", () => {
    const picker = container.querySelector('[data-testid="mobile-plan-picker"]')!;
    const text = picker.textContent!;
    expect(text).toContain("₹71/day");
    expect(text).toContain("₹499/wk");
    expect(text).toContain("₹27/day");
    expect(text).toContain("₹799/mo");
    expect(text).toContain("₹20/day");
    expect(text).toContain("₹1,799/3 mo");
  });

  it("mobile card shows the billed line and big per-day price for the selected plan", async () => {
    const card = () => container.querySelector('[data-plan-card="monthly"]')!;
    expect(card().textContent).toContain("₹799");
    expect(card().textContent).toContain("/month · billed monthly");
    expect(card().textContent).toContain("₹27");
    expect(card().textContent).toContain("/day");
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="mobile-plan-picker"] input[value="weekly"]')!.click();
    });
    const weekly = container.querySelector('[data-plan-card="weekly"]')!;
    expect(weekly.textContent).toContain("/week · billed weekly");
    expect(weekly.textContent).toContain("₹71");
  });

  it("spin to win shows the timer bar and discounts every plan's first period", async () => {
    await spinToWin();
    expect(container.querySelector("#cmResultSheet")!.className).toContain("show");
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    expect(container.querySelector("#cmResultSheet")!.textContent).toContain("You won a discount");
    expect(container.querySelector("#cmResultSheet")!.textContent).toContain("40% off");
    expect(container.querySelector("#cmResultSheet")!.textContent).toContain("Applied automatically to every plan");
    expect(container.querySelector("#cmBar")!.textContent).toContain("40% off expires in");
    const saved = JSON.parse(localStorage.getItem("cm_offer_v1")!);
    expect(saved.offer).toBe(40);
    expect(saved.expiresAt).toBeGreaterThan(Date.now());

    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).toContain("40% off applied");
    expect(card.textContent).toContain("then ₹799/month");
    expect(card.textContent).toContain("first month");
    expect(card.textContent).toContain("₹479");
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly · ₹479");
    const picker = container.querySelector('[data-testid="mobile-plan-picker"]')!;
    expect(picker.textContent).toContain("−40%");
    expect(picker.textContent).toContain("₹16/day"); // monthly 479/30
    expect(picker.textContent).toContain("₹479");
    expect(picker.textContent).toContain("₹43/day"); // weekly 299/7
    expect(picker.textContent).toContain("₹299");
    expect(picker.textContent).toContain("₹12/day"); // quarterly 1079/90
    expect(picker.textContent).toContain("₹1,079");

    // Weekly and quarterly cards get the same first-period treatment.
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="mobile-plan-picker"] input[value="weekly"]')!.click();
    });
    const weekly = container.querySelector('[data-plan-card="weekly"]')!;
    expect(weekly.textContent).toContain("first week");
    expect(weekly.textContent).toContain("40% off applied");
    expect(weekly.textContent).toContain("then ₹499/week");
    expect(weekly.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Weekly · ₹299");
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="mobile-plan-picker"] input[value="quarterly"]')!.click();
    });
    const quarterly = container.querySelector('[data-plan-card="quarterly"]')!;
    expect(quarterly.textContent).toContain("first 3 months");
    expect(quarterly.textContent).toContain("then ₹1,799 every 3 months");
    expect(quarterly.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Quarterly · ₹1,079");

    // Guests must sign in before the claim is honored: claim navigates to login, no checkout fired.
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmClaimBtn")!.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(card.textContent).toContain("40% off applied");
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(mockOpenSubscription).not.toHaveBeenCalled();
  });

  it("expiry ends the offer and restores the regular monthly display", async () => {
    await spinToWin();
    await act(async () => {
      vi.advanceTimersByTime(10 * 60 * 1000 + 500);
    });
    const bar = container.querySelector("#cmBar")!;
    expect(bar.className).toContain("expired");
    expect(bar.textContent).toContain("Your 40% offer has expired");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).not.toContain("40% off applied");
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly");
  });

  it("restores a saved unexpired offer from localStorage", async () => {
    // Single live page only: the offer widget uses document-level ids.
    act(() => root?.unmount());
    container.remove();
    localStorage.setItem("cm_offer_v1", JSON.stringify({ offer: 40, expiresAt: Date.now() + 5 * 60 * 1000 }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).toContain("40% off applied");
    // The wheel does not auto-open for a returning visitor.
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
  });

  it("?resetoffer clears the saved offer and the wheel reopens", async () => {
    localStorage.setItem("cm_offer_v1", JSON.stringify({ offer: 40, expiresAt: Date.now() + 5 * 60 * 1000 }));
    const { location } = window;
    // jsdom location is read-only; emulate the query by clearing via the exposed reset.
    await act(async () => {
      (window as any).CareermonkeOffer.reset();
      vi.advanceTimersByTime(400);
    });
    expect(localStorage.getItem("cm_offer_v1")).toBeNull();
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).not.toContain("40% off applied");
    void location;
  });

  it("Get my plan scrolls the selected card into view", async () => {
    await spinToWin();
    (Element.prototype.scrollIntoView as any).mockClear();
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmBarBtn")!.click();
    });
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});

describe("signed-in offer (server API)", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };
  const mockFetch = vi.fn();
  const activeOffer = (over: Record<string, any> = {}) => ({
    offer: {
      id: "off_1",
      status: "active",
      percent: 40,
      plan: "monthly",
      issuedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      serverNow: new Date(Date.now()).toISOString(),
      regularPaise: 79900,
      discountedPaise: 47900,
      ...over,
    },
  });

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockAuth.session = { user: { id: "fixture-user" }, access_token: "tok-1" };
    localStorage.clear();
    sessionStorage.clear();
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.paddingTop = "";
    document.documentElement.style.removeProperty("--cm-bar-h");
    vi.unstubAllGlobals();
    vi.useRealTimers();
    process.env = { ...env };
  });

  const mount = async () => {
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };

  it("active server offer: bar shows with server amounts, wheel stays closed", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(mockFetch).toHaveBeenCalledWith("/api/billing/offer", expect.objectContaining({ headers: { Authorization: "Bearer tok-1" } }));
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).toContain("40% off applied");
    expect(card.textContent).toContain("then ₹799/month");
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly · ₹479");
  });

  it("used offer: no wheel, no discount", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer({ status: "used" }) });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
    expect(container.querySelector('[data-plan-card="monthly"]')!.textContent).not.toContain("40% off applied");
  });

  it("no offer yet: wheel opens, spin POSTs once and shows server amounts, claim closes sheets", async () => {
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, json: async () => activeOffer() };
      return { ok: true, json: async () => ({ offer: null }) };
    });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(600);
    });
    expect(mockFetch).toHaveBeenCalledWith("/api/billing/offer", expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer tok-1" } }));
    const sheet = container.querySelector("#cmResultSheet")!;
    expect(sheet.className).toContain("show");
    expect(sheet.textContent).toContain("40% off");
    expect(sheet.textContent).toContain("Applied automatically to every plan");
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmClaimBtn")!.click();
      vi.advanceTimersByTime(300);
    });
    expect(sheet.className).not.toContain("show");
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
  });

  it("POST failure degrades gracefully: no discount, spin re-enabled", async () => {
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: false, status: 503, json: async () => ({ error: "OFFER_UNAVAILABLE", code: "OFFER_UNAVAILABLE" }) };
      return { ok: true, json: async () => ({ offer: null }) };
    });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(300);
    });
    expect(container.querySelector("#cmResultSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
    expect(container.querySelector('[data-plan-card="monthly"]')!.textContent).not.toContain("40% off applied");
    expect(container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.textContent).toBe("Spin");
  });

  it("buy with an active offer uses the one-time path with offerId, never the subscription path", async () => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true"; // even with auto-renew on, the offer is a one-time order
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).toContain("40% off applied");
    // No auto-renew consent checkbox while the offer covers the first month.
    expect(card.querySelector('[data-testid="autorenew-consent-checkbox"]')).toBeNull();
    await act(async () => {
      card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockOpenSubscription).not.toHaveBeenCalled();
    expect(mockHandleProCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ planCode: "monthly", offerId: "off_1" })
    );
  });

  it("a 409 offer rejection at order creation clears the offer state and hides the bar", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    mockHandleProCheckout.mockImplementation((opts: any) => opts.onOfferRejected?.("OFFER_EXPIRED"));
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).toContain("40% off applied");
    await act(async () => {
      card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(card.textContent).not.toContain("40% off applied");
    expect(card.textContent).toContain("₹799");
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
  });

  it("GET failure (503) degrades to the local flow", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: "x", code: "OFFER_UNAVAILABLE" }) });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
  });
});
