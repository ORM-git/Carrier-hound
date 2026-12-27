// @vitest-environment jsdom
/**
 * FIXTURE PROOF, NOT A LIVE PAYMENT WALK.
 *
 * The funnel walk of 19 Dec verified the order up to the payment screen on a marked demo visit, and separately that
 * an already-Pro account reaches onboarding on a direct visit. It never exercised the join: a marked demo visit whose
 * payment is confirmed, landing in onboarding. The walk reached pricing through Apply on a masked card, which is the
 * unmarked branch, so the marked return was never driven end to end.
 *
 * Nothing here charges anything: the Razorpay gateway is mocked at its module boundary, so `handleProCheckout` runs
 * for real - session read, target resolution, the success callback - and only the payment sheet is a stand-in. No
 * sandbox, no card, no server call. A live payment is the owner's to authorise and nobody has asked him for one.
 *
 * The order changed on 27 Dec 2026 (owner: "Matches setup pehele"): setup now happens before this page, so a
 * confirmed payment must hand the reader back to the job they tapped - or to the feed - and never into setup again.
 * The unmarked cell is here because it is the other half of the same rule: it returns to its own `next`, unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const checkoutCalls: any[] = [];
const subscriptionCalls: any[] = [];
const mockGetSession = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/billing/razorpay", () => ({
  openRazorpayCheckout: (options: any) => {
    checkoutCalls.push(options);
    return Promise.resolve();
  },
  openRazorpaySubscription: (options: any) => {
    subscriptionCalls.push(options);
    return Promise.resolve();
  },
  CHECKOUT_FAILURE_CODES: {},
  loadRazorpayScript: async () => true,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: vi.fn(), auth: { getSession: mockGetSession } }),
}));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...args: any[]) => mockGetProAccessStatus(...args),
}));

vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

import PricingPage from "../page";

describe("FIXTURE: a confirmed payment returns the reader to the job, not into setup again", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  function mountAt(search: string) {
    (window as any).location = { href: `http://localhost:3000/pricing${search}`, pathname: "/pricing", search };
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    sessionStorage.clear();
    checkoutCalls.length = 0;
    subscriptionCalls.length = 0;
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "demo-user", email: "d@example.com" } } } });
    mockGetProAccessStatus.mockReset().mockResolvedValue({ isPro: false });
    originalLocation = window.location;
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
    process.env.NEXT_PUBLIC_BILLING_ENABLED = originalBillingEnv;
    vi.restoreAllMocks();
  });

  /** Click Buy, then confirm the payment through the mocked gateway's success callback. */
  async function buyAndConfirm() {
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
    const buy = container.querySelector("button[data-plan-code='monthly']") as HTMLButtonElement | null;
    expect(buy, "the monthly Buy control is on the page").toBeTruthy();
    await act(async () => {
      buy!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const opened = checkoutCalls.at(-1) ?? subscriptionCalls.at(-1);
    expect(opened, "a checkout was opened with the gateway").toBeTruthy();
    expect(typeof opened.onSuccess, "the gateway was given a success callback").toBe("function");
    await act(async () => {
      opened.onSuccess();
      await Promise.resolve();
    });
  }

  it("marked demo visit: the confirmed payment lands on the job the reader tapped", async () => {
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}&demo=1`);
    await buyAndConfirm();

    const href = (window.location as any).href as string;
    // The handler assigns a path, not an origin: this is the URL the browser is told to load next.
    expect(href).toBe("/jobs?id=job-7");
    // The whole point of the reorder: setup already happened, so a payment must not send them back into it.
    expect(href).not.toContain("/onboarding");
  });

  it("marked demo visit with no job: the feed, unlocked", async () => {
    mountAt("?demo=1");
    await buyAndConfirm();
    expect((window.location as any).href).toBe("/jobs");
  });

  it("unmarked visit: the same confirmed payment returns the reader to the job it came with", async () => {
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}`);
    await buyAndConfirm();

    expect((window.location as any).href).toBe("/jobs?id=job-7");
  });

  it("unmarked visit with no destination: the plans page, as before", async () => {
    mountAt("");
    await buyAndConfirm();
    expect((window.location as any).href).toBe("/pricing");
  });
});
