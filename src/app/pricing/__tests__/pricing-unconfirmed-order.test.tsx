// @vitest-environment jsdom
// Row 9: an unconfirmed order lives on the account, not in this tab. Pricing read only sessionStorage, so a reader
// whose earlier checkout was never confirmed saw the ordinary sales page. This mounts the real page with one
// unconfirmed order on the account and asserts the notice is above the plans, names the order reference, and does
// NOT lock buying (main's call, 20 Dec).
//
// 21 Dec 2026: the copy stopped claiming a check. Nothing was ever checking: no cron, function or worker touched
// payment_orders, and the abandoned-order sweep now retires the rows the provider proves were never attempted.
//
// 22 Dec 2026: the copy also stopped branching on age. "Was never completed, nothing added" is only sayable when the
// provider shows zero attempts and zero paid, and attempts/paymentsCount are not columns on payment_orders - they come
// from the provider, and decideSweep leaves a row with an attempt at `created` on purpose. So the oldest row in this
// notice is the one most likely to have had an attempt, which is exactly the row the old age branch misdescribed. The
// assertions below are that every age renders the uncertain register, that no age renders a non-completion claim, and
// that a source read proves the claim is gone rather than merely unused.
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
import { LIVE_CHECKOUT_WINDOW_MS } from "@/components/billing/UnconfirmedOrdersNotice";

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

  it("an old add-on order is called a one-time purchase, and the page never says add-on", async () => {
    mockFrom.mockReturnValue(ordersQuery({ data: [createdOrder({ plan_code: null, addon_code: "addon_10" })], error: null }));
    await mountPage();
    const notice = container!.querySelector('[data-testid="pricing-unconfirmed-order"]');
    expect(notice?.textContent).toContain("one-time purchase");
    expect(container!.textContent).not.toMatch(/add-?on/i);
  });

  it("an unconfirmed order on the account is stated above the plans, with its reference, and buying stays open", async () => {
    mockFrom.mockReturnValue(ordersQuery({ data: [createdOrder()], error: null }));
    await mountPage();

    expect(container!.textContent).toContain("A checkout from an earlier visit was not confirmed");
    expect(container!.textContent).toContain("order_unconfirmed_1");
    // The notice states the facts rather than commanding the reader (live, 20 Dec: it said "Do not pay again" above
    // three enabled Buy buttons). Buying stays open, so the sentence may not tell them what to do.
    expect(container!.textContent).toContain("has not been confirmed yet");
    // 22 Dec, later: the site may not promise money the published policy does not promise. The policy refunds only a
    // "duplicate or failed-but-debited payment", defines a duplicate as multiple debits for the same order, and calls
    // even that a review inside 5-7 business days - so a second checkout paid twice is not it, and the sentence now
    // offers the support route instead of a refund.
    expect(container!.textContent).toContain("if both went through, contact support and we will sort it out");
    expect(container!.textContent).not.toContain("refundable");
    expect(container!.textContent).not.toContain("may be refundable");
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

  it("an order past the live window renders no notice at all (23 Dec)", async () => {
    // Red cell for the live window: before it, this row rendered the notice in the uncertain register, for a checkout
    // that ended days ago and that nothing in production will ever retire (the sweep is off). A reader was told a
    // payment of theirs was unconfirmed, indefinitely. Remove the isLiveCheckout filter and this cell fails.
    mockFrom.mockReturnValue(
      ordersQuery({ data: [createdOrder({ created_at: new Date(Date.now() - 3 * DAY).toISOString() })], error: null }),
    );
    await mountPage();

    expect(container!.querySelector('[data-testid="pricing-unconfirmed-order"]')).toBeNull();
    expect(container!.textContent).not.toContain("A checkout from an earlier visit was not confirmed");
    expect(container!.textContent).not.toContain("has not been confirmed yet");
    // And the sales page is untouched by its absence.
    expect(container!.querySelectorAll("button[data-plan-code]").length).toBeGreaterThan(0);
  });

  it("an order past the live window is not described at any age, and the boundary is the window itself", async () => {
    for (const ageMs of [LIVE_CHECKOUT_WINDOW_MS + 60_000, 30 * DAY]) {
      mockFrom.mockReturnValue(
        ordersQuery({ data: [createdOrder({ created_at: new Date(Date.now() - ageMs).toISOString() })], error: null }),
      );
      await mountPage();
      expect(container!.querySelector('[data-testid="pricing-unconfirmed-order"]')).toBeNull();
      act(() => root?.unmount());
      container?.remove();
      root = null;
      container = null;
    }
  });

  it("a live row keeps the notice, the re-read control and the reader's own cancel", async () => {
    mockFrom.mockReturnValue(
      ordersQuery({ data: [createdOrder({ created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString() })], error: null }),
    );
    await mountPage();

    expect(container!.querySelector('[data-testid="pricing-unconfirmed-order"]')).not.toBeNull();
    const buttons = Array.from(container!.querySelectorAll("button")).map((b) => b.textContent || "");
    // Inside the window a payment can still be settling, so the re-read can change the answer.
    expect(buttons.some((t) => t.includes("Check again"))).toBe(true);
    expect(buttons.some((t) => t.includes("Cancel this order"))).toBe(true);
  });

  it("two ages inside the window render the same sentence: the copy is not branched on age", async () => {
    mockFrom.mockReturnValue(
      ordersQuery({ data: [createdOrder({ created_at: new Date(Date.now() - 2 * 60 * 1000).toISOString() })], error: null }),
    );
    await mountPage();
    const fresh = container!.querySelector('[data-testid="pricing-unconfirmed-order"]')!.textContent || "";
    act(() => root?.unmount());
    container?.remove();

    mockFrom.mockReturnValue(
      ordersQuery({
        data: [createdOrder({ created_at: new Date(Date.now() - 55 * 60 * 1000).toISOString() })],
        error: null,
      }),
    );
    await mountPage();
    const later = container!.querySelector('[data-testid="pricing-unconfirmed-order"]')!.textContent || "";

    // The stamp inside the sentence is the order's own time, so the comparison starts at the fixed phrase.
    const tail = (t: string) => (t.match(/has not been confirmed yet\.[\s\S]*?sort it out\./) || [""])[0];
    expect(tail(fresh)).not.toBe("");
    expect(tail(later)).toBe(tail(fresh));
  });

  it("the component source cannot reintroduce a non-completion claim", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const src = readFileSync(
      path.join(process.cwd(), "src/components/billing/UnconfirmedOrdersNotice.tsx"),
      "utf8",
    );
    // The claim is not merely unreachable - it is not in the file, so no future age branch can bring it back unnoticed.
    expect(src).not.toContain("was never completed");
    expect(src).not.toContain("Nothing has been added");
    // And no money promise: the policy's refund is a reviewed exception for a duplicate debit on one order, not an
    // entitlement a pricing page can announce.
    expect(src).not.toContain("a duplicate is refundable");
    // And the copy is not branched on created_at at all: one sentence, rendered for every row.
    expect(src).not.toContain("? `A checkout you started");
  });

  it("no unconfirmed order: no notice, the ordinary sales page", async () => {
    mockFrom.mockReturnValue(ordersQuery({ data: [], error: null }));
    await mountPage();

    expect(container!.textContent).not.toContain("A checkout from an earlier visit was not confirmed");
    expect(container!.querySelectorAll("button[data-plan-code]").length).toBeGreaterThan(0);
  });

  it("a failed read renders no notice and never takes the sales page down", async () => {
    mockFrom.mockReturnValue(ordersQuery({ error: { message: "boom" } }));
    await mountPage();

    expect(container!.textContent).not.toContain("A checkout from an earlier visit was not confirmed");
    expect(container!.querySelectorAll("button[data-plan-code]").length).toBeGreaterThan(0);
  });

  it("a guest never reads payment_orders", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockFrom.mockReturnValue(ordersQuery({ data: [], error: null }));
    await mountPage();

    expect(mockFrom).not.toHaveBeenCalledWith("payment_orders");
  });
});
