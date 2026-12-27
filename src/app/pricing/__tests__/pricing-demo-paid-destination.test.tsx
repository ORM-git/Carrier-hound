// @vitest-environment jsdom
/**
 * Owner, 27 Dec 2026 (app chat): "Matches setup pehele" - matches setup comes before payment, so a reader who pays on
 * a demo arrival has already been through setup and must not be handed back into it. A completed payment now lands on
 * the job they tapped inside the demo, or on the feed, and the plain arrival keeps the return path it always had.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockHandleProCheckout = vi.fn();
const mockGetSession = vi.fn();
const mockGetProAccessStatus = vi.fn();

vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...args: any[]) => mockHandleProCheckout(...args),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: vi.fn(),
    auth: { getSession: mockGetSession },
  }),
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

describe("where a completed payment from the demo goes", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalLocation: Location;
  const originalBillingEnv = process.env.NEXT_PUBLIC_BILLING_ENABLED;

  const DEMO_RETURN = "/demo?category=engineering&phase=post_pricing";

  function mountAt(search: string) {
    (window as any).location = { href: `http://localhost:3000/pricing${search}`, pathname: "/pricing", search };
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    sessionStorage.clear();
    mockHandleProCheckout.mockReset();
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "demo-user" } } } });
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

  async function mountAndBuyMonthly() {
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
    expect(buy).toBeTruthy();
    await act(async () => {
      buy!.click();
      await Promise.resolve();
    });
  }

  it("a demo visit with no job goes to the feed, not back into setup", async () => {
    mountAt(`?next=${encodeURIComponent(DEMO_RETURN)}&demo=1`);
    await mountAndBuyMonthly();

    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
    const target = mockHandleProCheckout.mock.calls[0][0].redirectTarget as string;
    expect(target).toBe("/jobs");
    // The whole point of the reorder: setup already happened, so the payment must not reopen it.
    expect(target).not.toContain("/onboarding");
  });

  it("returns the job a reader tapped inside the demo straight to that job", async () => {
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}&demo=1`);
    await mountAndBuyMonthly();

    const target = mockHandleProCheckout.mock.calls[0][0].redirectTarget as string;
    expect(target).toBe("/jobs?id=job-7");
    expect(target).not.toContain("/onboarding");
  });

  it("leaves an ordinary pricing arrival exactly as it was: the payment returns the reader to their own path", async () => {
    // No demo marker: this is the paywall from the feed, where the reader is already onboarded.
    mountAt(`?next=${encodeURIComponent("/jobs?id=job-7")}`);
    await mountAndBuyMonthly();

    expect(mockHandleProCheckout.mock.calls[0][0].redirectTarget).toBe("/jobs?id=job-7");
  });
});
