// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What the page sends when a plan is bought, read off the real order request (checkout is NOT mocked here).
// Layout work on this page must leave every body below exactly as it is.
vi.mock("@/lib/supabase/client", () => {
  const session = { user: { id: "fixture-user", email: "fixture@example.invalid" }, access_token: "fixture-token" };
  return { createClient: () => ({ auth: { getSession: async () => ({ data: { session } }), getUser: async () => ({ data: { user: session.user } }) } }) };
});
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/billing/PricingOffer", () => ({ default: () => null }));
vi.mock("@/components/billing/UnconfirmedOrdersNotice", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/billing/ownedPlan", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/ownedPlan")>()),
  getOwnedPlan: async () => ({ status: "none", plan: null, expiresAt: null }),
}));

import PricingPage from "../page";

describe("the order request each Buy button sends", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };
  const fetchMock = vi.fn();
  const flush = async () => {
    for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const orders = () =>
    fetchMock.mock.calls
      .filter(([url]) => String(url).includes("/razorpay/order"))
      .map(([url, init]) => ({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) }));

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_fixture";
    sessionStorage.clear();
    fetchMock.mockReset().mockImplementation(async (url: string) =>
      String(url).includes("/promo/check")
        ? { ok: true, status: 200, json: async () => ({ percent: 40, discountedPaise: 49900, regularPaise: 49900 }) }
        : { ok: false, status: 503, json: async () => ({ error: "fixture stops here" }) }
    );
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(createElement(PricingPage)); });
    await flush();
  });
  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    vi.unstubAllGlobals();
    process.env = { ...env };
  });

  const buy = async (id: string) => {
    await act(async () => { container.querySelector<HTMLButtonElement>(`button[data-plan-code="${id}"]`)!.click(); });
    await flush();
  };

  describe.each(["weekly", "monthly", "quarterly"])("%s", (id) => {
    it("no spin and no code: Buy opens the drawer and sends nothing", async () => {
      const opened = vi.fn();
      document.addEventListener("cm:try-luck", opened);
      await buy(id);
      document.removeEventListener("cm:try-luck", opened);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(orders()).toEqual([]);
    });
    it("spin offer applied", async () => {
      await act(async () => {
        document.dispatchEvent(new CustomEvent("cm:offer-claimed", { detail: { offer: 40, firstMonth: 499, regular: 499, offerId: "off_1" } }));
      });
      await buy(id);
      expect(orders()).toMatchSnapshot();
    });
    it("promo code applied", async () => {
      const input = container.querySelector<HTMLInputElement>("#promo-code")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "FIXTURE40");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      await flush();
      expect(container.textContent).toContain("Code FIXTURE40 applied.");
      await buy(id);
      expect(orders()).toMatchSnapshot();
    });
  });
});
