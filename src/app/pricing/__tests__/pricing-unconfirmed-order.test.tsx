// @vitest-environment jsdom
// Row 9: an unconfirmed order lives on the account, not in this tab. Pricing read only sessionStorage, so a reader
// whose earlier checkout was never confirmed saw the ordinary sales page. This mounts the real page with one
// unconfirmed order on the account and asserts the notice is above the plans, names the order reference, and does
// NOT lock buying (main's call, 20 Dec).
//
// 21 Dec 2026: the copy stopped claiming a check. Nothing was ever checking: no cron, function or worker touched
// payment_orders, and the abandoned-order sweep now retires the rows the provider proves were never attempted. So
// the assertions here are that the notice states what is true (not completed, no confirmed payment) and never says
// a payment is being checked, in either age branch.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockGetSession = vi.fn();
const mockFrom = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: mockFrom, auth: { getSession: mockGetSession } }),
}));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: vi.fn(),
  openRazorpaySubscription: vi.fn(),
}));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children?: any }) => createElement("div", null, children),
}));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";

const DAY = 24 * 60 * 60 * 1000;
const createdOrder = (over: Record<string, unknown> = {}) => ({
  id: "row-1",
  provider_order_id: "order_unconfirmed_1",
  plan_code: "monthly",
  addon_code: null,
  amount_paise: 79900,
  currency: "INR",
  created_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
  ...over,
});

function ordersQuery(result: any) {
  const q: any = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    order: vi.fn(() => q),
    limit: vi.fn(async () => result),
  };
  return q;
}

describe("Pricing shows an unconfirmed order on the account (row 9)", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    sessionStorage.clear();
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "u-row9" } } } });
    mockFrom.mockReset();
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false });
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_live_fixture";
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    vi.clearAllMocks();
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

  it("an unconfirmed order on the account is stated above the plans, with its reference, and buying stays open", async () => {
    mockFrom.mockReturnValue(ordersQuery({ data: [createdOrder()], error: null }));
    await mountPage();

    expect(container!.textContent).toContain("A checkout from an earlier visit was not completed");
    expect(container!.textContent).toContain("order_unconfirmed_1");
    // The notice states the facts rather than commanding the reader (live, 20 Dec: it said "Do not pay again" above
    // three enabled Buy buttons). Buying stays open, so the sentence may not tell them what to do.
    expect(container!.textContent).toContain("has not been confirmed yet");
    expect(container!.textContent).toContain("a duplicate is refundable, so the choice is yours");
    expect(container!.textContent).not.toContain("Do not pay again");
    // 21 Dec: nothing checks a payment, so no branch may say something is being checked.
    expect(container!.textContent).not.toContain("being checked");
    expect(container!.textContent).not.toContain("We check the same payment");
    // Above the plans: the notice precedes the first plan card in the document.
    // Read the DOM order directly rather than scanning the rendered HTML string - the repo-wide
    // XSS sink audit rejects any use of the raw HTML property outside the JSON-LD component,
    // reads included, so this compares node positions instead.
    const notice = container!.querySelector('[data-testid="pricing-unconfirmed-order"]');
    const firstPlan = container!.querySelector("[data-plan-code]");
    expect(notice).not.toBeNull();
    expect(firstPlan).not.toBeNull();
    expect(notice!.compareDocumentPosition(firstPlan!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Not a lock: main's call, 20 Dec - an old unconfirmed order is often dead.
    const buys = Array.from(container!.querySelectorAll("button[data-plan-code]")) as HTMLButtonElement[];
    expect(buys.length).toBeGreaterThan(0);
    expect(buys.every((b) => b.disabled)).toBe(false);
    // The read is scoped to this account, this mode, and only unconfirmed rows.
    const q = mockFrom.mock.results[0].value;
    expect(q.eq).toHaveBeenCalledWith("user_id", "u-row9");
    expect(q.eq).toHaveBeenCalledWith("mode", "live");
    expect(q.eq).toHaveBeenCalledWith("status", "created");
  });

  it("an unconfirmed order older than the sweep window says nothing was confirmed and offers no check", async () => {
    mockFrom.mockReturnValue(
      ordersQuery({ data: [createdOrder({ created_at: new Date(Date.now() - 3 * DAY).toISOString() })], error: null }),
    );
    await mountPage();

    expect(container!.textContent).toContain("was never completed");
    expect(container!.textContent).toContain("we have no confirmed payment for it");
    expect(container!.textContent).not.toContain("unlikely to still be settling");
    // Outside the window nothing writes to the row, so "Check again" could not change the answer.
    const buttons = Array.from(container!.querySelectorAll("button")).map((b) => b.textContent || "");
    expect(buttons.some((t) => t.includes("Check again"))).toBe(false);
    // The reader can still retire it themselves.
    expect(buttons.some((t) => t.includes("Cancel this order"))).toBe(true);
  });

  it("no unconfirmed order: no notice, the ordinary sales page", async () => {
    mockFrom.mockReturnValue(ordersQuery({ data: [], error: null }));
    await mountPage();

    expect(container!.textContent).not.toContain("A checkout from an earlier visit was not completed");
    expect(container!.querySelectorAll("button[data-plan-code]").length).toBeGreaterThan(0);
  });

  it("a failed read renders no notice and never takes the sales page down", async () => {
    mockFrom.mockReturnValue(ordersQuery({ error: { message: "boom" } }));
    await mountPage();

    expect(container!.textContent).not.toContain("A checkout from an earlier visit was not completed");
    expect(container!.querySelectorAll("button[data-plan-code]").length).toBeGreaterThan(0);
  });

  it("a guest never reads payment_orders", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockFrom.mockReturnValue(ordersQuery({ data: [], error: null }));
    await mountPage();

    expect(mockFrom).not.toHaveBeenCalledWith("payment_orders");
  });
});
