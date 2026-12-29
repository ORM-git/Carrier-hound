// @vitest-environment jsdom
/**
 * A Pro reader on /pricing is not told he is Free while the plan read is still in flight (main, 29 Dec 2026).
 *
 * The header pill speaks only on a definitive answer - that rule was set on 11 Dec after the owner saw "free" on a
 * Pro account, and /resume, /tracker, /profile and /jobs pass the tri-state. /pricing handed the bar its `false`
 * default instead, so between mount and the billing read a Pro reader saw a Free pill, and if the read failed he
 * kept it. A missing pill is a reader who does not know his plan for a second; a wrong pill is a reader who thinks
 * he was downgraded. Restore `isPro={isPro}` on the shell below and the unknown-plan cell goes red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const proReads = vi.hoisted(() => ({ queue: [] as Array<(v: { isPro: boolean }) => void> }));

vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: vi.fn(), openRazorpaySubscription: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u-1", email: "fixture@example.invalid" }, access_token: "tok" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }),
}));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: () => new Promise((resolve) => { proReads.queue.push(resolve as any); }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _prefetch, ...p }: any) => createElement("a", { href, ...p }, children),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/pricing",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));
// The shell is what the page hands the plan to; render the real bar with the real props so the assertion is on
// what a reader sees, not on an argument.
vi.mock("@/components/shell/LoggedInAppShell", async () => {
  const { default: AppTopBar } = await import("@/components/shell/AppTopBar");
  return {
    default: (p: any) =>
      createElement("div", null,
        createElement(AppTopBar, { authResolved: true, pageLabel: p.pageLabel, user: p.user, isPro: p.isPro }),
        p.children),
  };
});
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

describe("the plan pill on /pricing", () => {
  let root: Root | null = null;
  let container: HTMLElement;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    proReads.queue.length = 0;
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: true, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
    })) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ currentPlan: null, plans: {} }), { status: 200 })));
    window.history.replaceState(null, "", "/pricing");
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.unstubAllGlobals();
  });

  async function render() {
    root = createRoot(container);
    await act(async () => { root!.render(createElement(PricingPage)); });
  }

  async function answerPro(isPro: boolean) {
    await act(async () => { proReads.queue.shift()?.({ isPro }); });
  }

  it("says nothing about the plan while the read is in flight, then says Pro when the answer is Pro", async () => {
    await render();

    // The read has not answered: no plan claim at all, rather than a Free pill on a Pro reader.
    expect(document.querySelector('[data-testid="app-mobile-plan-pill"]')).toBeNull();

    await answerPro(true);
    expect(document.querySelector('[data-testid="app-mobile-plan-pill"]')?.textContent).toBe("Pro");
  });

  it("still says Free once a Free plan is definitive", async () => {
    await render();
    await answerPro(false);
    expect(document.querySelector('[data-testid="app-mobile-plan-pill"]')?.textContent).toBe("Free");
  });
});
