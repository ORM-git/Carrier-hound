// @vitest-environment jsdom
/**
 * Owner walk, 19 Dec 2026 on cac71e89: after a 100%-off code granted Pro, the page did not move - the only forward
 * control was "Back to jobs". A granted code is the payment step, so it leaves by the same destination a completed
 * checkout uses. Since 27 Dec 2026 ("Matches setup pehele") that destination is the job the reader tapped or the feed:
 * setup has already happened by the time anyone reaches this page, so it is never reopened here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockHandleProCheckout = vi.fn();
const mockOpenSubscription = vi.fn();
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...a: any[]) => mockHandleProCheckout(...a),
  openRazorpaySubscription: (...a: any[]) => mockOpenSubscription(...a),
}));
const mockAuth = vi.hoisted(() => ({ session: null as any }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: mockAuth.session } }) },
    from: () => ({
      select: () => ({
        eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
      }),
    }),
  }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const reducedMotion = {
  matches: true,
  media: "(prefers-reduced-motion: reduce)",
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  onchange: null,
  dispatchEvent: () => false,
};

const DEMO_RETURN = "/demo?category=healthcare&phase=post_pricing";

describe("a granted promo code moves the reader on", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let assign: ReturnType<typeof vi.fn>;
  const env = { ...process.env };
  const realLocation = window.location;

  async function mountAt(search: string) {
    assign = vi.fn();
    (window as any).location = { href: `http://localhost:3000/pricing${search}`, pathname: "/pricing", search, assign };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
  }

  async function applyCode(code: string) {
    const input = container.querySelector<HTMLInputElement>("#promo-code");
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input!, code);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    const apply = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Apply");
    expect(apply).toBeTruthy();
    await act(async () => {
      apply!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockAuth.session = { user: { id: "fixture-user" }, access_token: "fixture-token" };
    localStorage.clear();
    sessionStorage.clear();
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        const url = String(input);
        if (url.includes("/api/billing/promo/check")) {
          return new Response(JSON.stringify({ ok: true, percent: 100, plan: "monthly", regularPaise: 79900, discountedPaise: 0 }), { status: 200 });
        }
        if (url.includes("/api/billing/promo/redeem")) {
          return new Response(JSON.stringify({ granted: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      })
    );
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.paddingTop = "";
    document.documentElement.style.removeProperty("--cm-bar-h");
    (window as any).location = realLocation;
    process.env = { ...env };
    vi.restoreAllMocks();
  });

  it("leaves for the feed when a code was the payment step on a demo visit", async () => {
    await mountAt(`?next=${encodeURIComponent(DEMO_RETURN)}&demo=1`);
    await applyCode("FULL100");
    expect(assign).toHaveBeenCalledWith("/jobs");
  });

  it("leaves for the arrival's own destination on an ordinary pricing visit", async () => {
    await mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}`);
    await applyCode("FULL100");
    expect(assign).toHaveBeenCalledWith("/jobs?id=job-7");
  });

  it("does not navigate when the arrival names no destination, so the page is not reloaded onto itself", async () => {
    await mountAt("");
    await applyCode("FULL100");
    expect(assign).not.toHaveBeenCalled();
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent || "").toMatch(/code accepted/i);
  });
});
