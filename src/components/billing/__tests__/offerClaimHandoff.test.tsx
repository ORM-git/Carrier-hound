// @vitest-environment jsdom
/**
 * The 40% a guest wins has to survive the sign-up (owner, 25 Dec 2026). The guest's offer lives only in this
 * browser's localStorage and the row the order prices against is server-side and one per user, so nothing about it
 * crossed the auth boundary: the claim click dropped it, and a reader who spun once and signed up was shown the
 * wheel again (or, after signing in from another tab, a discounted price the order would not charge).
 *
 * Cells: the claim rides in the returnTo; a signed-in load with ?claim=1 issues the account's offer and shows the
 * discounted amount with no wheel; a guest offer on screen when the account appears is replaced the same way; and
 * when the account cannot be given an offer the discount is cleared and said out loud.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingOffer from "@/components/billing/PricingOffer";

const reducedMotion = { matches: true, media: "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };

const OFFER = {
  id: "offer-1",
  status: "active",
  percent: 40,
  regularPaise: 79900,
  discountedPaise: 47900,
  expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  serverNow: new Date().toISOString(),
};

function stubLocation(href: string) {
  const u = new URL(href);
  const obj: any = {
    href,
    search: u.search,
    pathname: u.pathname,
    hash: u.hash,
    origin: u.origin,
    assign: (v: string) => { obj.href = v; },
    replace: (v: string) => { obj.href = v; },
  };
  Object.defineProperty(window, "location", { value: obj, writable: true, configurable: true });
  return obj;
}

describe("the guest's 40% crosses the auth boundary", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const fetchMock = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const render = async (accessToken: string | null) => {
    await act(async () => {
      root!.render(createElement(PricingOffer, { authReady: true, accessToken }));
      await Promise.resolve();
    });
  };

  const spinAsGuest = async () => {
    await act(async () => { vi.advanceTimersByTime(1300); });
    await act(async () => { container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click(); });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => { vi.advanceTimersByTime(500); });
  };

  it("a guest's claim carries the claim into the returnTo instead of dropping it", async () => {
    const loc = stubLocation("https://careermonke.test/pricing");
    await render(null);
    await spinAsGuest();
    expect(container.querySelector("#cmResultSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmClaimBtn")!.click();
      vi.advanceTimersByTime(200);
    });
    expect(loc.href).toBe("/login?returnTo=%2Fpricing%3Fclaim%3D1");
  });

  it("a signed-in load with ?claim=1 issues the offer and shows the discount with no wheel", async () => {
    stubLocation("https://careermonke.test/pricing?claim=1");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== "/api/billing/offer") throw new Error(`unexpected ${url}`);
      if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ offer: OFFER }) };
      return { ok: true, status: 200, json: async () => ({ offer: null }) };
    });
    const claimed: any[] = [];
    const onClaimed = (e: Event) => claimed.push((e as CustomEvent).detail);
    document.addEventListener("cm:offer-claimed", onClaimed);
    try {
      await render("tok-1");
      await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(200); });

      const posts = fetchMock.mock.calls.filter((c) => (c[1] as RequestInit)?.method === "POST");
      expect(posts).toHaveLength(1);
      expect((posts[0][1] as any).headers.Authorization).toBe("Bearer tok-1");

      // The promise is kept without a second gamble: the wheel and the choice sheet never appear.
      expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
      expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
      // ...and the discounted amount is on screen, from the server's own numbers.
      expect(container.querySelector('[data-cm="offer"]')!.textContent).toBe("40");
      expect(container.querySelector("#cmBar")!.className).toContain("show");
      expect(claimed.at(-1)).toMatchObject({ offerId: "offer-1", firstMonth: 479, regular: 799 });
    } finally {
      document.removeEventListener("cm:offer-claimed", onClaimed);
    }
  });

  it("a guest offer on screen when the account appears is replaced by the account's own offer", async () => {
    stubLocation("https://careermonke.test/pricing");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== "/api/billing/offer") throw new Error(`unexpected ${url}`);
      if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ offer: OFFER }) };
      return { ok: true, status: 200, json: async () => ({ offer: null }) };
    });
    await render(null);
    await spinAsGuest();
    expect(localStorage.getItem("cm_offer_v1")).toBeTruthy(); // the guest's local 40%, with no server row behind it

    const claimed: any[] = [];
    const onClaimed = (e: Event) => claimed.push((e as CustomEvent).detail);
    document.addEventListener("cm:offer-claimed", onClaimed);
    try {
      await render("tok-1"); // the reader signed in from another tab
      await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(300); });

      expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit)?.method === "POST")).toBe(true);
      // The discount on screen is now the account's, so the order route prices the number the reader sees.
      expect(claimed.at(-1)).toMatchObject({ offerId: "offer-1" });
      expect(container.querySelector("#cmBar")!.className).toContain("show");
    } finally {
      document.removeEventListener("cm:offer-claimed", onClaimed);
    }
  });

  it("when the account cannot be given the offer, the discount is cleared and said out loud", async () => {
    stubLocation("https://careermonke.test/pricing");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== "/api/billing/offer") throw new Error(`unexpected ${url}`);
      if (init?.method === "POST") return { ok: false, status: 409, json: async () => ({ code: "OFFER_USED" }) };
      return { ok: true, status: 200, json: async () => ({ offer: null }) };
    });
    await render(null);
    await spinAsGuest();

    const resets: Event[] = [];
    const onReset = (e: Event) => resets.push(e);
    document.addEventListener("cm:offer-reset", onReset);
    try {
      await render("tok-1");
      await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(300); });

      const note = container.querySelector("#cmBarNote")!;
      expect(note.textContent).toBe("This discount is not available on your account. The regular price is shown now.");
      // The page is told to drop the discount, so the plan cards go back to the regular prices.
      expect(resets.length).toBeGreaterThan(0);
    } finally {
      document.removeEventListener("cm:offer-reset", onReset);
    }
  });
});
